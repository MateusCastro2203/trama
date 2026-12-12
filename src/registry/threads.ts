// The registry of group threads: conversations with several bots.
// A conversation with one bot (`dm-<bot>`) needs no entry here; it exists as
// soon as someone writes to that bot. A group thread says who is in it and
// who answers when nobody is named.

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';

export type ThreadConfig = {
  id: string;
  title: string;
  botIds: string[];
  /** The bot that gets a message that names nobody. Null only when every member was deleted. */
  defaultBotId: string | null;
};
export type ThreadInput = { title: string; botIds: string[]; defaultBotId: string };

export class InvalidThreadError extends Error {
  readonly field: 'title' | 'botIds' | 'defaultBotId';
  constructor(field: InvalidThreadError['field'], message: string) {
    super(message);
    this.name = 'InvalidThreadError';
    this.field = field;
  }
}
export class UnknownThreadError extends Error {
  constructor(id: string) {
    super(`unknown thread: ${id}`);
    this.name = 'UnknownThreadError';
  }
}
export class ThreadLimitError extends Error {
  constructor() {
    super(`there can be at most ${MAX_THREADS} group threads`);
    this.name = 'ThreadLimitError';
  }
}

export const MAX_THREADS = 50;
export const MAX_THREAD_BOTS = 10;
export const MAX_TITLE_CHARS = 60;
/** Every group thread id starts with this, so it can never be taken for a `dm-<bot>` one. */
export const GROUP_PREFIX = 'g-';
const THREAD_ID_RE = /^g-[a-z0-9][a-z0-9-]{0,45}$/;
const MAX_RETIRED_IDS = 1_000;

const fileSchema = z.strictObject({
  version: z.literal(1),
  threads: z
    .array(
      z.strictObject({
        id: z.string().regex(THREAD_ID_RE),
        title: z.string().min(1).max(MAX_TITLE_CHARS),
        botIds: z.array(z.string().min(1).max(64)).max(MAX_THREAD_BOTS),
        defaultBotId: z.string().min(1).max(64).nullable(),
      }),
    )
    .max(MAX_THREADS)
    .refine((threads) => new Set(threads.map((thread) => thread.id)).size === threads.length, 'duplicate thread id'),
  retiredIds: z.array(z.string().regex(THREAD_ID_RE)).max(MAX_RETIRED_IDS).default([]),
});

const copy = (thread: ThreadConfig): ThreadConfig => ({ ...thread, botIds: [...thread.botIds] });

function slugify(title: string): string {
  const slug = title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug === '' ? 'conversa' : slug;
}

type OpenOptions = {
  file: string;
  /** Ids of the bots that exist right now. */
  botIds: () => string[];
};

export class ThreadRegistry {
  private threads: ThreadConfig[];
  /** Ids of removed threads. Their events stay on disk; a new thread with the same id would open showing them. */
  private retiredIds: string[];
  private readonly file: string;
  private readonly botIds: () => string[];
  /** Changes run one at a time, each one validated against the result of the previous. */
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(threads: ThreadConfig[], retiredIds: string[], options: OpenOptions) {
    this.threads = threads;
    this.retiredIds = retiredIds;
    this.file = options.file;
    this.botIds = options.botIds;
  }

  static async open(options: OpenOptions): Promise<ThreadRegistry> {
    let raw: string | null = null;
    try {
      raw = await readFile(options.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (raw !== null) {
      try {
        const parsed = fileSchema.parse(JSON.parse(raw));
        return new ThreadRegistry(parsed.threads, parsed.retiredIds, options);
      } catch (error) {
        // Never overwrite in silence something a person may have edited by hand.
        const aside = `${options.file}.broken`;
        await rename(options.file, aside);
        console.error(`cookies-bot: ${options.file} could not be read and was moved to ${aside}:`, (error as Error).message);
      }
    }
    return new ThreadRegistry([], [], options);
  }

  list(): ThreadConfig[] {
    return this.threads.map(copy);
  }

  get(id: string): ThreadConfig | null {
    const thread = this.threads.find((t) => t.id === id);
    return thread ? copy(thread) : null;
  }

  create(input: ThreadInput): Promise<ThreadConfig> {
    return this.change(() => {
      if (this.threads.length >= MAX_THREADS) throw new ThreadLimitError();
      const valid = this.validate(input, null);
      const thread: ThreadConfig = { id: this.freeId(valid.title), ...valid };
      return { threads: [...this.threads, thread], result: thread };
    });
  }

  /** `check` runs right before the change is computed; if it throws, nothing changes. */
  update(id: string, input: ThreadInput, check?: () => void): Promise<ThreadConfig> {
    return this.change(() => {
      if (!this.threads.some((t) => t.id === id)) throw new UnknownThreadError(id);
      check?.();
      const thread: ThreadConfig = { id, ...this.validate(input, id) };
      return { threads: this.threads.map((t) => (t.id === id ? thread : t)), result: thread };
    });
  }

  remove(id: string, check?: () => void): Promise<void> {
    return this.change(() => {
      if (!this.threads.some((t) => t.id === id)) throw new UnknownThreadError(id);
      check?.();
      return {
        threads: this.threads.filter((t) => t.id !== id),
        retiredIds: [...this.retiredIds, id].slice(-MAX_RETIRED_IDS),
        result: undefined,
      };
    });
  }

  /** Takes a bot that no longer exists out of every thread. Returns the threads that changed. */
  forgetBot(botId: string): Promise<ThreadConfig[]> {
    return this.change(() => {
      const changed: ThreadConfig[] = [];
      const threads = this.threads.map((thread) => {
        if (!thread.botIds.includes(botId)) return thread;
        const botIds = thread.botIds.filter((id) => id !== botId);
        const next = { ...thread, botIds, defaultBotId: thread.defaultBotId === botId ? (botIds[0] ?? null) : thread.defaultBotId };
        changed.push(next);
        return next;
      });
      return { threads, result: changed };
    });
  }

  /** Strict: used when creating and editing, never when reading the file. */
  private validate(input: ThreadInput, ownId: string | null): Omit<ThreadConfig, 'id'> {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (title === '' || title.length > MAX_TITLE_CHARS) {
      throw new InvalidThreadError('title', `the title must have between 1 and ${MAX_TITLE_CHARS} characters`);
    }
    if (this.threads.some((t) => t.id !== ownId && t.title.toLowerCase() === title.toLowerCase())) {
      throw new InvalidThreadError('title', 'another thread already has this title');
    }
    const known = new Set(this.botIds());
    const members = Array.isArray(input.botIds) ? input.botIds : null;
    if (
      members === null ||
      members.length === 0 ||
      members.length > MAX_THREAD_BOTS ||
      new Set(members).size !== members.length ||
      members.some((id) => typeof id !== 'string' || !known.has(id))
    ) {
      throw new InvalidThreadError('botIds', `a thread has between 1 and ${MAX_THREAD_BOTS} bots that exist, none repeated`);
    }
    if (!members.includes(input.defaultBotId)) {
      throw new InvalidThreadError('defaultBotId', 'the default bot must be one of the bots of the thread');
    }
    return { title, botIds: [...members], defaultBotId: input.defaultBotId };
  }

  private freeId(title: string): string {
    const base = GROUP_PREFIX + slugify(title);
    const taken = new Set([...this.threads.map((t) => t.id), ...this.retiredIds]);
    if (!taken.has(base)) return base;
    for (let n = 2; ; n += 1) {
      const suffix = `-${n}`;
      const candidate = base.slice(0, 42 - suffix.length) + suffix;
      if (!taken.has(candidate)) return candidate;
    }
  }

  /** Runs one change after the previous finished. Memory changes only once the file is written. */
  private change<T>(compute: () => { threads: ThreadConfig[]; retiredIds?: string[]; result: T }): Promise<T> {
    const run = this.queue.then(async () => {
      const { threads, retiredIds = this.retiredIds, result } = compute();
      await this.save(threads, retiredIds);
      this.threads = threads;
      this.retiredIds = retiredIds;
      if (Array.isArray(result)) return result.map((thread) => copy(thread as ThreadConfig)) as T;
      return (result === undefined ? result : copy(result as ThreadConfig)) as T;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  /** Written beside the file and moved into place: a crash never leaves half a file. */
  private async save(threads: ThreadConfig[], retiredIds: string[]): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ version: 1, threads, retiredIds }, null, 2)}\n`);
    await rename(temporary, this.file);
  }
}
