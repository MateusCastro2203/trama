// What the person says about themselves, the rules they set for every bot,
// and three limits: how long a sensitive tool waits for them, how long a
// connector's tool may run, and how many scheduled runs a day may have. Kept in `<home>/settings.json`.
//
// The texts go into every bot's instructions (`composeInstructions`). They are
// the person's own words, changed only through the API behind the window token.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';

export type ProfileData = {
  /** How the person wants to be called. One line. */
  name: string;
  /** About the person; shared with every bot. */
  about: string;
  /** Rules for every bot. A bot's own instructions win over them. */
  rules: string;
  /** How long a sensitive tool call waits for the person before it is denied. */
  approvalMinutes: number;
  /** How long a connector's tool may run. */
  toolMinutes: number;
  /** How many runs the schedules may start in one day, all of them together. */
  scheduledRunsPerDay: number;
};

export const DEFAULT_PROFILE: ProfileData = Object.freeze({ name: '', about: '', rules: '', approvalMinutes: 5, toolMinutes: 1, scheduledRunsPerDay: 48 });

const FIELDS = {
  name: z.string().max(80).regex(/^[^\r\n]*$/),
  about: z.string().max(2_000),
  rules: z.string().max(4_000),
  approvalMinutes: z.number().int().min(1).max(60),
  // The connector pool itself gives up on any call after 15 minutes.
  toolMinutes: z.number().int().min(1).max(15),
  scheduledRunsPerDay: z.number().int().min(1).max(200),
};
const profileSchema = z.strictObject(FIELDS);
const patchSchema = profileSchema.partial();
// A file written before a field existed has no such field: it gets the default, it is not a broken file.
const fileSchema = z.strictObject({
  version: z.literal(1),
  profile: z.strictObject({ ...FIELDS, scheduledRunsPerDay: FIELDS.scheduledRunsPerDay.default(DEFAULT_PROFILE.scheduledRunsPerDay) }),
});

export class InvalidProfileError extends Error {
  /** The field that was refused, or `body` when the change as a whole is not one. */
  readonly field: string;
  constructor(field: string) {
    super(`invalid profile: ${field}`);
    this.name = 'InvalidProfileError';
    this.field = field;
  }
}

export class Profile {
  private data: ProfileData = { ...DEFAULT_PROFILE };
  /** One write at a time, in the order they were asked for. */
  private writing: Promise<unknown> = Promise.resolve();
  private readonly file: string;

  private constructor(file: string) {
    this.file = file;
  }

  static async open(options: { file: string }): Promise<Profile> {
    const profile = new Profile(options.file);
    let raw: string | null = null;
    try {
      raw = await readFile(options.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (raw === null) return profile;
    try {
      profile.data = fileSchema.parse(JSON.parse(raw)).profile;
    } catch (error) {
      // Never overwrite in silence something a person may have edited by hand.
      const aside = `${options.file}.broken`;
      await rename(options.file, aside);
      console.error(`trama: ${options.file} could not be read and was moved to ${aside}:`, (error as Error).message);
    }
    return profile;
  }

  get(): ProfileData {
    return { ...this.data };
  }

  /** Changes the fields given and keeps the rest. Nothing in a text is trimmed or rewritten. */
  update(change: unknown): Promise<ProfileData> {
    const parsed = patchSchema.safeParse(change);
    if (!parsed.success) {
      const first = parsed.error.issues[0]?.path[0];
      return Promise.reject(new InvalidProfileError(typeof first === 'string' && first in FIELDS ? first : 'body'));
    }
    const run = this.writing.then(async () => {
      const next: ProfileData = { ...this.data, ...parsed.data };
      await this.save(next);
      this.data = next;
      return { ...next };
    });
    this.writing = run.catch(() => {});
    return run;
  }

  /** Written whole to a temporary file first; readable by the owner only: it says things about a person. */
  private async save(data: ProfileData): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ version: 1, profile: data }, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.file);
  }
}

/**
 * A bot's instructions followed by what the person said about themselves and
 * asks of every bot. With nothing said the text is the bot's own, unchanged:
 * an engine session belongs to one set of instructions, and it must not be
 * lost for nothing.
 */
export function composeInstructions(instructions: string, profile: Pick<ProfileData, 'name' | 'about' | 'rules'>): string {
  const name = profile.name.trim();
  const about = profile.about.trim();
  const rules = profile.rules.trim();
  const parts = [instructions];
  if (name !== '' || about !== '') {
    parts.push(['## About the person you are talking to', ...(name === '' ? [] : [`Name: ${name}`]), ...(about === '' ? [] : [about])].join('\n'));
  }
  if (rules !== '') {
    parts.push(['## Rules the person set for every bot', rules, 'Where these differ from your own instructions above, your own instructions win.'].join('\n'));
  }
  return parts.join('\n\n');
}
