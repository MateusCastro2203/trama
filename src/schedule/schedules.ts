// The schedules a person or a bot made, kept in `<home>/schedules.json` with
// the last runs of each. A schedule is a request sent to a bot at a set time;
// it holds no permission of its own.

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { THREAD_ID_RE } from '../core/events.ts';
import { nextAfter, whenSchema, type When } from './when.ts';

/** Fits the approval card of `schedule_task`, whole. */
export const PROMPT_MAX_CHARS = 1500;
export const RUNS_KEPT = 50;

/** `running` is a run that started and has not ended yet. */
export const RUN_OUTCOMES = ['running', 'done', 'failed', 'cancelled', 'expired', 'skipped', 'lost'] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

const runSchema = z.strictObject({
  at: z.string().min(1).max(40),
  outcome: z.enum(RUN_OUTCOMES),
  /** Why it was skipped, lost or stopped. A code, never text from a conversation. */
  reason: z.string().min(1).max(60).optional(),
  /** How many runs one `lost` line stands for. */
  count: z.number().int().min(1).optional(),
  turnId: z.string().min(1).max(200).optional(),
});
export type ScheduleRun = z.infer<typeof runSchema>;

const FIELDS = {
  // One line: it is shown in lists, in notices and in front of the request a bot reads.
  name: z.string().min(1).max(80).regex(/^[^\r\n\u0000-\u001f\u2028\u2029]*$/),
  botId: z.string().min(1).max(64),
  threadId: z.string().regex(THREAD_ID_RE),
  prompt: z.string().max(PROMPT_MAX_CHARS).refine((text) => text.trim() !== ''),
  when: whenSchema,
  enabled: z.boolean(),
};
const inputSchema = z.strictObject({ ...FIELDS, enabled: FIELDS.enabled.optional() });
const changeSchema = z.strictObject(FIELDS).partial();
const scheduleSchema = z.strictObject({
  id: z.string().regex(/^s-[0-9a-f]{8}$/),
  ...FIELDS,
  createdBy: z.enum(['person', 'bot']),
  pausedReason: z.string().min(1).max(60).optional(),
  lastRun: z.string().nullable(),
  nextRun: z.string().nullable(),
  runs: z.array(runSchema).max(RUNS_KEPT),
});
/** The runs started on one local day, all schedules together: the daily cap counts these, not the trimmed history. */
const startedSchema = z.strictObject({ day: z.string().max(10), count: z.number().int().min(0) });
type Started = z.infer<typeof startedSchema>;
const fileSchema = z.strictObject({ version: z.literal(1), schedules: z.array(scheduleSchema), started: startedSchema.optional() });

/** `YYYY-MM-DD` of this computer's calendar. */
const localDay = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

export type Schedule = z.infer<typeof scheduleSchema>;
export type ScheduleInput = z.infer<typeof inputSchema>;

export class InvalidScheduleError extends Error {
  /** The field that was refused, or `body` when the whole is not a schedule. */
  readonly field: string;
  constructor(field: string) {
    super(`invalid schedule: ${field}`);
    this.name = 'InvalidScheduleError';
    this.field = field;
  }
}

export class UnknownScheduleError extends Error {
  constructor(id: string) {
    super(`unknown schedule: ${id}`);
    this.name = 'UnknownScheduleError';
  }
}

const refused = (error: z.ZodError) => {
  const first = error.issues[0]?.path[0];
  return new InvalidScheduleError(typeof first === 'string' && first in FIELDS ? first : 'body');
};
const copy = (schedule: Schedule): Schedule => structuredClone(schedule);

export class Schedules {
  private items: Schedule[] = [];
  private started: Started = { day: '', count: 0 };
  /** One write at a time, in the order they were asked for. */
  private writing: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly file: string;
  private readonly now: () => Date;

  private constructor(file: string, now: () => Date) {
    this.file = file;
    this.now = now;
  }

  static async open(options: { file: string; now: () => Date }): Promise<Schedules> {
    const schedules = new Schedules(options.file, options.now);
    let raw: string | null = null;
    try {
      raw = await readFile(options.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (raw === null) return schedules;
    try {
      const parsed = fileSchema.parse(JSON.parse(raw));
      schedules.items = parsed.schedules;
      if (parsed.started) schedules.started = parsed.started;
    } catch (error) {
      // Never overwrite in silence something a person may have edited by hand.
      const aside = `${options.file}.broken`;
      await rename(options.file, aside);
      console.error(`trama: ${options.file} could not be read and was moved to ${aside}:`, (error as Error).message);
    }
    return schedules;
  }

  list(): Schedule[] {
    return this.items.map(copy);
  }

  /** How many runs started on the local day of `date`, all schedules together. */
  startedOn(date: Date): number {
    return this.started.day === localDay(date) ? this.started.count : 0;
  }

  get(id: string): Schedule | null {
    const found = this.items.find((schedule) => schedule.id === id);
    return found ? copy(found) : null;
  }

  create(input: unknown, createdBy: 'person' | 'bot'): Promise<Schedule> {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return Promise.reject(refused(parsed.error));
    return this.change((items) => {
      let id = `s-${randomBytes(4).toString('hex')}`;
      while (items.some((schedule) => schedule.id === id)) id = `s-${randomBytes(4).toString('hex')}`;
      const enabled = parsed.data.enabled ?? true;
      const nextRun = enabled ? this.next(parsed.data.when) : null;
      // Switched on with no time left to run: it would show "on" and never run.
      if (enabled && nextRun === null) throw new InvalidScheduleError('when');
      const made: Schedule = { id, ...parsed.data, enabled, createdBy, lastRun: null, nextRun, runs: [] };
      return { items: [...items, made], result: made };
    });
  }

  /** Changes the fields given and keeps the rest. Nothing in a text is trimmed or rewritten. */
  update(id: string, change: unknown): Promise<Schedule> {
    const parsed = changeSchema.safeParse(change);
    if (!parsed.success) return Promise.reject(refused(parsed.error));
    return this.change((items) => {
      const old = items.find((schedule) => schedule.id === id);
      if (!old) throw new UnknownScheduleError(id);
      const next: Schedule = { ...old, ...parsed.data };
      next.nextRun = next.enabled ? this.next(next.when) : null;
      if (next.enabled && next.nextRun === null) throw new InvalidScheduleError('when');
      // Switched on by a person: whatever paused it has been seen.
      if (next.enabled) delete next.pausedReason;
      return { items: items.map((schedule) => (schedule.id === id ? next : schedule)), result: next };
    });
  }

  async remove(id: string): Promise<void> {
    await this.change((items) => {
      if (!items.some((schedule) => schedule.id === id)) throw new UnknownScheduleError(id);
      return { items: items.filter((schedule) => schedule.id !== id), result: null };
    });
  }

  /** For the scheduler: one line of history, and where the schedule stands after it. */
  record(id: string, run: ScheduleRun, times: { lastRun?: string; nextRun: string | null; enabled?: boolean; pausedReason?: string }): Promise<Schedule> {
    return this.change((items) => {
      const old = items.find((schedule) => schedule.id === id);
      if (!old) throw new UnknownScheduleError(id);
      const next: Schedule = {
        ...old,
        runs: [runSchema.parse(run), ...old.runs].slice(0, RUNS_KEPT),
        nextRun: times.nextRun,
        ...(times.lastRun === undefined ? {} : { lastRun: times.lastRun }),
        ...(times.enabled === undefined ? {} : { enabled: times.enabled }),
        ...(times.pausedReason === undefined ? {} : { pausedReason: times.pausedReason }),
      };
      let started: Started | undefined;
      if (run.turnId !== undefined) {
        const day = localDay(new Date(run.at));
        started = { day, count: this.started.day === day ? this.started.count + 1 : 1 };
      }
      return { items: items.map((schedule) => (schedule.id === id ? next : schedule)), result: next, started };
    });
  }

  /** For the scheduler: the outcome of a run that was recorded as started. */
  finish(id: string, turnId: string, outcome: RunOutcome, reason?: string): Promise<Schedule | null> {
    return this.change((items) => {
      const old = items.find((schedule) => schedule.id === id);
      if (!old) return { items, result: null };
      const runs = old.runs.map((run) => (run.turnId === turnId ? { ...run, outcome, ...(reason === undefined ? {} : { reason }) } : run));
      const next: Schedule = { ...old, runs };
      return { items: items.map((schedule) => (schedule.id === id ? next : schedule)), result: next };
    });
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private next(when: When): string | null {
    return nextAfter(when, this.now())?.toISOString() ?? null;
  }

  private change<T>(work: (items: Schedule[]) => { items: Schedule[]; result: T; started?: Started }): Promise<T extends Schedule ? Schedule : T> {
    const run = this.writing.then(async () => {
      const { items, result, started } = work(this.items);
      if (items !== this.items || started !== undefined) {
        await this.save(items, started ?? this.started);
        this.items = items;
        if (started !== undefined) this.started = started;
        for (const listener of this.listeners) listener();
      }
      return (result !== null && typeof result === 'object' && 'runs' in result ? copy(result as unknown as Schedule) : result) as T extends Schedule ? Schedule : T;
    });
    this.writing = run.catch(() => {});
    return run;
  }

  /** Written whole to a temporary file first; readable by the owner only: a request can say things about a person. */
  private async save(items: Schedule[], started: Started): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ version: 1, schedules: items, started }, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.file);
  }
}
