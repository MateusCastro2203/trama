import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { DIFFICULTIES, MAX_ROUTE_CANDIDATES, TASK_TYPES, type Difficulty, type TaskType } from '../core/events.ts';

export type ModelEntry = {
  /** `engine/model`, as in a bot's configuration. */
  model: string;
  /** Relative cost, not money. */
  costWeight: number;
  /** 0 to 100, one per kind of task. */
  scores: Record<TaskType, number>;
  /** Where the numbers come from. */
  source: string;
};

export type ModelTable = {
  /** The score a model needs to be trusted with a task of each difficulty. */
  minScore: Record<Difficulty, number>;
  models: ModelEntry[];
};

const MAX_FILE_CHARS = 200_000;
const score = z.number().min(0).max(100);
const perKey = <K extends string>(keys: readonly K[]) =>
  z.strictObject(Object.fromEntries(keys.map((key) => [key, score])) as Record<K, typeof score>);

const tableSchema = z.strictObject({
  minScore: perKey(DIFFICULTIES),
  models: z
    .array(
      z.strictObject({
        model: z.string().regex(/^[a-z0-9_-]{1,40}\/[A-Za-z0-9._-]{1,100}$/),
        costWeight: z.number().positive().max(1_000_000),
        scores: perKey(TASK_TYPES),
        source: z.string().trim().min(1).max(2_000),
      }),
    )
    .min(1)
    // Every model here is a candidate, and one event lists them all.
    .max(MAX_ROUTE_CANDIDATES)
    .refine((models) => new Set(models.map((m) => m.model)).size === models.length, 'repeated model'),
});

/** Throws when the text is not YAML or is not a model table. */
export function parseModelTable(text: string): ModelTable {
  if (text.length > MAX_FILE_CHARS) throw new Error('model table is too large');
  return tableSchema.parse(parse(text)) as ModelTable;
}

/**
 * Reads the table the user edits. The first read creates it from the defaults.
 * A file that cannot be used is set aside as `.broken` and replaced by the
 * defaults: a typo in a hand-edited file must not stop the app.
 */
export function loadModelTable(file: string, defaultsFile: string): Promise<ModelTable> {
  // One read of a file at a time. Several turns read the table at once, and two
  // of them setting the same broken file aside would trip over each other.
  const next = (reading.get(file) ?? Promise.resolve()).then(() => readTable(file, defaultsFile));
  const settled = next.then(
    () => {},
    () => {},
  );
  reading.set(file, settled);
  void settled.then(() => {
    if (reading.get(file) === settled) reading.delete(file);
  });
  return next;
}

const reading = new Map<string, Promise<void>>();

async function readTable(file: string, defaultsFile: string): Promise<ModelTable> {
  let text: string | null = null;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (text !== null) {
    try {
      return parseModelTable(text);
    } catch (error) {
      await rename(file, `${file}.broken`);
      // Said out loud: otherwise an edit with a typo would seem to have been ignored.
      const why = error instanceof Error ? error.message.split('\n')[0] : String(error);
      console.warn(`router: the model table could not be used and was set aside as ${file}.broken; the defaults apply (${why})`);
    }
  }
  const defaults = await readFile(defaultsFile, 'utf8');
  const table = parseModelTable(defaults);
  await mkdir(dirname(file), { recursive: true });
  // Written beside it and moved into place: whoever reads the file sees all of it or none.
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, defaults);
  await rename(temporary, file);
  return table;
}
