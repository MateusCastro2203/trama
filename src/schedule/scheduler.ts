// The scheduler: at each check it looks at what is due and starts, skips or
// marks as lost. It starts a turn the same way a person's message does, and
// holds no permission: a scheduled turn waits for approval like any other.
//
// Nothing runs late. A time that passed while the app was closed or asleep is
// written down as lost; the schedule goes on from the next one.

import { TurnActiveError } from '../harness/harness.ts';
import { UnknownScheduleError, type RunOutcome, type Schedule, type Schedules } from './schedules.ts';
import { countBetween, nextAfter } from './when.ts';

/** How late a run may still start. Also how long a busy conversation is waited for. */
export const START_GRACE_MS = 10 * 60_000;
const TICK_MS = 20_000;

export type TurnEnd = 'done' | 'failed' | 'cancelled' | 'expired';
export type ScheduleNotice = { scheduleId: string; name: string; botId: string; outcome: RunOutcome | 'started' };

export type SchedulerDeps = {
  schedules: Schedules;
  now: () => Date;
  send(input: { threadId: string; botId: string; text: string; schedule: { id: string; name: string } }): Promise<{ turnId: string }>;
  /** Tells how each root turn ended. */
  onTurnEnd(listener: (turnId: string, how: TurnEnd) => void): () => void;
  botExists(botId: string): boolean;
  /** True for the bot's own conversation and for a registered group the bot is in. */
  threadAccepts(threadId: string, botId: string): boolean;
  capPerDay: () => number;
  /** Names and an outcome only: never text of a conversation. */
  notify?: (event: ScheduleNotice) => void;
};

export class ScheduleBusyError extends Error {
  constructor(id: string) {
    super(`schedule ${id} cannot start now: its last run or its conversation is still busy`);
    this.name = 'ScheduleBusyError';
  }
}
export class DailyCapError extends Error {
  constructor() {
    super('the daily cap of scheduled runs was reached');
    this.name = 'DailyCapError';
  }
}
export class ScheduleTargetError extends Error {
  readonly reason: 'bot_removed' | 'thread_removed';
  constructor(reason: 'bot_removed' | 'thread_removed') {
    super(`the schedule cannot run: ${reason}`);
    this.name = 'ScheduleTargetError';
    this.reason = reason;
  }
}

const sameLocalDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export class Scheduler {
  private readonly deps: SchedulerDeps;
  /** Schedule -> the turn of its run that has not ended. */
  private readonly active = new Map<string, string>();
  /** Due times that were tried and found their conversation busy: `id|nextRun`. */
  private readonly tried = new Set<string>();
  private work: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopListening: (() => void) | null = null;
  private recovered = false;

  constructor(deps: SchedulerDeps) {
    this.deps = deps;
    this.stopListening = deps.onTurnEnd((turnId, how) => {
      this.queue(() => this.ended(turnId, how));
    });
  }

  start(): void {
    if (this.timer !== null) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.stopListening?.();
    this.stopListening = null;
  }

  /** One check of what is due. Checks never overlap. */
  tick(): Promise<void> {
    return this.queue(() => this.check());
  }

  /** Resolves when everything asked so far is written. */
  async settled(): Promise<void> {
    await this.work;
  }

  /** How many runs started today, all schedules together. */
  startedToday(): number {
    const now = this.deps.now();
    let count = 0;
    for (const schedule of this.deps.schedules.list()) {
      for (const run of schedule.runs) if (run.turnId !== undefined && sameLocalDay(new Date(run.at), now)) count += 1;
    }
    return count;
  }

  /** Starts a schedule's request now, whether it is on or off. Its next time stays as it was. */
  runNow(id: string): Promise<{ turnId: string }> {
    return this.queue(async () => {
      const schedule = this.deps.schedules.get(id);
      if (!schedule) throw new UnknownScheduleError(id);
      const gone = this.gone(schedule);
      if (gone !== null) throw new ScheduleTargetError(gone);
      if (this.active.has(id)) throw new ScheduleBusyError(id);
      if (this.startedToday() >= this.deps.capPerDay()) throw new DailyCapError();
      const now = this.deps.now().toISOString();
      let turnId: string;
      try {
        ({ turnId } = await this.send(schedule));
      } catch (error) {
        if (error instanceof TurnActiveError) throw new ScheduleBusyError(id);
        throw error;
      }
      this.active.set(id, turnId);
      await this.deps.schedules.record(id, { at: now, outcome: 'running', turnId }, { lastRun: now, nextRun: schedule.nextRun });
      this.tell(schedule, 'started');
      return { turnId };
    });
  }

  private queue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.work.then(task);
    this.work = run.catch((error) => {
      if (!(error instanceof ScheduleBusyError || error instanceof DailyCapError || error instanceof ScheduleTargetError || error instanceof UnknownScheduleError)) {
        console.error('scheduler:', error);
      }
    });
    return run;
  }

  private send(schedule: Schedule): Promise<{ turnId: string }> {
    return this.deps.send({ threadId: schedule.threadId, botId: schedule.botId, text: schedule.prompt, schedule: { id: schedule.id, name: schedule.name } });
  }

  private gone(schedule: Schedule): 'bot_removed' | 'thread_removed' | null {
    if (!this.deps.botExists(schedule.botId)) return 'bot_removed';
    if (!this.deps.threadAccepts(schedule.threadId, schedule.botId)) return 'thread_removed';
    return null;
  }

  private tell(schedule: Schedule, outcome: ScheduleNotice['outcome']): void {
    try {
      this.deps.notify?.({ scheduleId: schedule.id, name: schedule.name, botId: schedule.botId, outcome });
    } catch (error) {
      console.error('scheduler: a notice failed', error);
    }
  }

  private async ended(turnId: string, how: TurnEnd): Promise<void> {
    const found = [...this.active].find(([, active]) => active === turnId);
    if (!found) return;
    this.active.delete(found[0]);
    const schedule = await this.deps.schedules.finish(found[0], turnId, how);
    if (schedule) this.tell(schedule, how);
  }

  /** A run still marked as running that no turn of this core stands for: the core stopped in the middle of it. */
  private async recover(): Promise<void> {
    this.recovered = true;
    for (const schedule of this.deps.schedules.list()) {
      for (const run of schedule.runs) {
        if (run.outcome === 'running' && run.turnId !== undefined && this.active.get(schedule.id) !== run.turnId) {
          await this.deps.schedules.finish(schedule.id, run.turnId, 'failed', 'interrupted');
        }
      }
    }
  }

  private async check(): Promise<void> {
    if (!this.recovered) await this.recover();
    const now = this.deps.now();
    for (const schedule of this.deps.schedules.list()) {
      if (!schedule.enabled || schedule.nextRun === null) continue;
      const due = new Date(schedule.nextRun);
      if (due.getTime() > now.getTime()) continue;
      try {
        await this.handle(schedule, due, now);
      } catch (error) {
        // One schedule that cannot be written must not stop the others.
        console.error(`scheduler: ${schedule.id}`, error);
      }
    }
  }

  private async handle(schedule: Schedule, due: Date, now: Date): Promise<void> {
    const { schedules } = this.deps;
    const at = now.toISOString();
    const key = `${schedule.id}|${schedule.nextRun}`;
    const nextRun = nextAfter(schedule.when, now)?.toISOString() ?? null;
    // A schedule with no time left has done what it was for: off, and still in the list.
    const then = { nextRun, ...(nextRun === null ? { enabled: false } : {}) };
    const skip = async (reason: string) => {
      this.tried.delete(key);
      this.tell(await schedules.record(schedule.id, { at, outcome: 'skipped', reason }, then), 'skipped');
    };

    const gone = this.gone(schedule);
    if (gone !== null) {
      this.tried.delete(key);
      await schedules.record(schedule.id, { at, outcome: 'skipped', reason: gone }, { nextRun: null, enabled: false, pausedReason: gone });
      this.tell(schedule, 'skipped');
      return;
    }
    if (now.getTime() - due.getTime() > START_GRACE_MS) {
      if (this.tried.has(key)) return skip('thread_busy');
      const count = Math.max(1, countBetween(schedule.when, new Date(due.getTime() - 1), now));
      this.tell(await schedules.record(schedule.id, { at, outcome: 'lost', reason: 'app_closed', count }, then), 'lost');
      return;
    }
    if (this.active.has(schedule.id)) return skip('previous_run_active');
    if (this.startedToday() >= this.deps.capPerDay()) return skip('daily_cap');

    let turnId: string;
    try {
      ({ turnId } = await this.send(schedule));
    } catch (error) {
      if (error instanceof TurnActiveError) {
        // Somebody is using the conversation. Nothing is written: the next check tries again.
        this.tried.add(key);
        return;
      }
      console.error(`scheduler: ${schedule.id} could not start`, error);
      this.tried.delete(key);
      this.tell(await schedules.record(schedule.id, { at, outcome: 'failed', reason: 'could_not_start' }, then), 'failed');
      return;
    }
    this.tried.delete(key);
    this.active.set(schedule.id, turnId);
    await schedules.record(schedule.id, { at, outcome: 'running', turnId }, { lastRun: at, ...then });
    this.tell(schedule, 'started');
  }
}
