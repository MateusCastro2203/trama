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
export async function loadModelTable(file: string, defaultsFile: string): Promise<ModelTable> {
  let text: string | null = null;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (text !== null) {
    try {
      return parseModelTable(text);
    } catch {
      await rename(file, `${file}.broken`);
    }
  }
  const defaults = await readFile(defaultsFile, 'utf8');
  const table = parseModelTable(defaults);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, defaults);
  return table;
}
