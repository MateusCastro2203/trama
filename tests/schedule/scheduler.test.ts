import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { TurnActiveError } from '../../src/harness/harness.ts';
import { DailyCapError, ScheduleBusyError, ScheduleTargetError, Scheduler, START_GRACE_MS, type TurnEnd } from '../../src/schedule/scheduler.ts';
import { Schedules, UnknownScheduleError } from '../../src/schedule/schedules.ts';

const MINUTE = 60_000;
const START = Date.parse('2026-12-13T12:00:00Z');

let dir: string;
let now: number;
let schedules: Schedules;
let scheduler: Scheduler;
let sent: { threadId: string; botId: string; text: string; schedule: { id: string; name: string }; turnId: string }[];
let busyThreads: Set<string>;
let bots: Set<string>;
let threads: Set<string>;
let cap: number;
let ends: ((turnId: string, how: TurnEnd) => void)[];
let notices: string[];
let sendFails: Error | null;
/** Turn -> its conversation, while it runs: what makes the harness refuse a second turn there. */
let running: Map<string, string>;

const at = (minutes: number) => new Date(START + minutes * MINUTE).toISOString();
const go = async (minutes: number) => {
  now = START + minutes * MINUTE;
  await scheduler.tick();
};
const end = async (turnId: string, how: TurnEnd = 'done') => {
  running.delete(turnId);
  for (const listener of ends) listener(turnId, how);
  await scheduler.settled();
};
const every = (minutes: number, over: Record<string, unknown> = {}) =>
  schedules.create({ name: 'Job', botId: 'a', threadId: 'dm-a', prompt: 'do it', when: { kind: 'every', minutes, from: at(0) }, ...over }, 'person');
const runsOf = (id: string) => schedules.get(id)!.runs.map((run) => [run.outcome, run.reason ?? null]);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'trama-scheduler-'));
  now = START;
  sent = [];
  busyThreads = new Set();
  bots = new Set(['a', 'b']);
  threads = new Set(['dm-a', 'dm-b', 'g-room']);
  cap = 48;
  ends = [];
  notices = [];
  sendFails = null;
  running = new Map();
  schedules = await Schedules.open({ file: join(dir, 'schedules.json'), now: () => new Date(now) });
  scheduler = new Scheduler({
    schedules,
    now: () => new Date(now),
    async send(input) {
      if (sendFails) throw sendFails;
      if (busyThreads.has(input.threadId) || [...running.values()].includes(input.threadId)) throw new TurnActiveError(input.threadId);
      const turnId = `turn-${sent.length + 1}`;
      running.set(turnId, input.threadId);
      sent.push({ ...input, turnId });
      return { turnId };
    },
    onTurnEnd(listener) {
      ends.push(listener);
      return () => {};
    },
    botExists: (botId) => bots.has(botId),
    threadAccepts: (threadId) => threads.has(threadId),
    capPerDay: () => cap,
    notify: (event) => notices.push(`${event.name}:${event.outcome}`),
  });
});
afterEach(async () => {
  scheduler.stop();
  await rm(dir, { recursive: true, force: true });
});

test('nothing runs before its time; at its time it runs once, with the request and the schedule', async () => {
  const job = await every(60);
  await go(59);
  expect(sent).toEqual([]);
  await go(60);
  await go(60);
  await go(61);
  expect(sent).toEqual([{ threadId: 'dm-a', botId: 'a', text: 'do it', schedule: { id: job.id, name: 'Job' }, turnId: 'turn-1' }]);
  expect(schedules.get(job.id)).toMatchObject({ lastRun: at(60), nextRun: at(120), runs: [{ at: at(60), outcome: 'running', turnId: 'turn-1' }] });
  expect(notices).toEqual(['Job:started']);
});

test('how the turn ended is written on its run', async () => {
  const job = await every(60);
  await go(60);
  await end('turn-1', 'expired');
  expect(schedules.get(job.id)!.runs).toEqual([{ at: at(60), outcome: 'expired', turnId: 'turn-1' }]);
  expect(notices).toEqual(['Job:started', 'Job:expired']);
  await end('turn-unknown');
  expect(schedules.get(job.id)!.runs).toHaveLength(1);
});

test('while the run before is still going, the next one is skipped', async () => {
  const job = await every(15);
  await go(15);
  await go(30);
  expect(sent).toHaveLength(1);
  expect(runsOf(job.id)).toEqual([['skipped', 'previous_run_active'], ['running', null]]);
  await end('turn-1');
  await go(45);
  expect(sent).toHaveLength(2);
});

test('a time that passed with the app closed is lost, in one line that counts them, and never runs late', async () => {
  const job = await every(15);
  await go(8 * 60 + 5);
  expect(sent).toEqual([]);
  expect(schedules.get(job.id)).toMatchObject({ nextRun: at(8 * 60 + 15), lastRun: null, runs: [{ at: at(8 * 60 + 5), outcome: 'lost', reason: 'app_closed', count: 32 }] });
  expect(notices).toEqual(['Job:lost']);
  await go(8 * 60 + 15);
  expect(sent).toHaveLength(1);
});

test('up to ten minutes late it still runs; one second more and it is lost', async () => {
  const onTime = await every(60, { name: 'A' });
  await go(60 + START_GRACE_MS / MINUTE);
  expect(sent).toHaveLength(1);
  expect(schedules.get(onTime.id)!.nextRun).toBe(at(120));
  now = START + 120 * MINUTE + START_GRACE_MS + 1000;
  await end('turn-1');
  await scheduler.tick();
  expect(sent).toHaveLength(1);
  expect(runsOf(onTime.id)[0]).toEqual(['lost', 'app_closed']);
});

test('a busy conversation is tried again; it runs when the conversation is free', async () => {
  const job = await every(60);
  busyThreads.add('dm-a');
  await go(60);
  await go(62);
  expect(sent).toEqual([]);
  expect(schedules.get(job.id)).toMatchObject({ nextRun: at(60), runs: [] });
  busyThreads.clear();
  await go(63);
  expect(sent).toHaveLength(1);
  expect(schedules.get(job.id)).toMatchObject({ lastRun: at(63), nextRun: at(120) });
});

test('busy for more than ten minutes: skipped, said to be busy, not lost', async () => {
  const job = await every(60);
  busyThreads.add('dm-a');
  await go(60);
  await go(71);
  expect(sent).toEqual([]);
  expect(schedules.get(job.id)).toMatchObject({ nextRun: at(120), runs: [{ outcome: 'skipped', reason: 'thread_busy' }] });
  expect(notices).toEqual(['Job:skipped']);
});

test('two schedules in one conversation at the same minute never run together', async () => {
  const one = await every(60, { name: 'One' });
  const two = await every(60, { name: 'Two' });
  await go(60);
  expect(sent.map((s) => s.schedule.name)).toEqual(['One']);
  await go(61);
  expect(sent).toHaveLength(1);
  await end('turn-1');
  await go(62);
  expect(sent.map((s) => s.schedule.name)).toEqual(['One', 'Two']);
  expect(runsOf(one.id)).toEqual([['done', null]]);
  expect(runsOf(two.id)).toEqual([['running', null]]);
});

test('the day has a cap for all schedules together; over it, runs are skipped and say why', async () => {
  cap = 2;
  const one = await every(15, { name: 'One' });
  const two = await every(15, { name: 'Two', botId: 'b', threadId: 'dm-b' });
  await go(15);
  expect(sent).toHaveLength(2);
  await end('turn-1');
  await end('turn-2');
  await go(30);
  expect(sent).toHaveLength(2);
  expect(runsOf(one.id)[0]).toEqual(['skipped', 'daily_cap']);
  expect(runsOf(two.id)[0]).toEqual(['skipped', 'daily_cap']);
  // The next local day starts a new count.
  await go(24 * 60 + 15);
  expect(runsOf(one.id)[0]![0]).toBe('lost');
  await go(24 * 60 + 30);
  expect(sent).toHaveLength(4);
});

test('a bot or a conversation that is gone pauses the schedule with the reason; nothing is sent', async () => {
  const noBot = await every(60, { name: 'NoBot' });
  const noThread = await every(60, { name: 'NoThread', botId: 'b', threadId: 'g-room' });
  bots.delete('a');
  threads.delete('g-room');
  await go(60);
  expect(sent).toEqual([]);
  expect(schedules.get(noBot.id)).toMatchObject({ enabled: false, pausedReason: 'bot_removed', nextRun: null });
  expect(schedules.get(noThread.id)).toMatchObject({ enabled: false, pausedReason: 'thread_removed', nextRun: null });
  await go(120);
  expect(sent).toEqual([]);
});

test('a bot removed while its run goes on: the run ends as it ended, and the next time pauses', async () => {
  const job = await every(60);
  await go(60);
  bots.delete('a');
  await end('turn-1', 'failed');
  await go(120);
  expect(schedules.get(job.id)).toMatchObject({ enabled: false, pausedReason: 'bot_removed' });
  expect(runsOf(job.id).at(-1)).toEqual(['failed', null]);
});

test('a schedule for one time runs and is switched off, and stays in the list', async () => {
  const job = await schedules.create({ name: 'Once', botId: 'a', threadId: 'dm-a', prompt: 'x', when: { kind: 'once', at: at(30) } }, 'person');
  await go(30);
  expect(sent).toHaveLength(1);
  expect(schedules.get(job.id)).toMatchObject({ enabled: false, nextRun: null });
  expect(schedules.get(job.id)!.pausedReason).toBeUndefined();
});

test('a schedule for one time that was missed is lost and switched off', async () => {
  const job = await schedules.create({ name: 'Once', botId: 'a', threadId: 'dm-a', prompt: 'x', when: { kind: 'once', at: at(30) } }, 'person');
  await go(300);
  expect(sent).toEqual([]);
  expect(schedules.get(job.id)).toMatchObject({ enabled: false, nextRun: null, runs: [{ outcome: 'lost', count: 1 }] });
});

test('a clock set back does not run the same time twice', async () => {
  await every(60);
  await go(60);
  await end('turn-1');
  await go(30);
  await go(59);
  expect(sent).toHaveLength(1);
  await go(120);
  expect(sent).toHaveLength(2);
});

test('a schedule that is off does nothing', async () => {
  await every(60, { enabled: false });
  await go(600);
  expect(sent).toEqual([]);
});

test('a send that fails for another reason is written as failed, and the schedule goes on', async () => {
  const job = await every(60);
  sendFails = new Error('engine not installed');
  await go(60);
  expect(schedules.get(job.id)).toMatchObject({ nextRun: at(120), runs: [{ outcome: 'failed', reason: 'could_not_start' }] });
  sendFails = null;
  await go(120);
  expect(sent).toHaveLength(1);
});

test('run now: runs a paused one, counts in the cap, leaves the next time alone', async () => {
  cap = 1;
  const job = await every(60, { enabled: false });
  expect(await scheduler.runNow(job.id)).toEqual({ turnId: 'turn-1' });
  expect(schedules.get(job.id)).toMatchObject({ enabled: false, nextRun: null, lastRun: at(0), runs: [{ outcome: 'running', turnId: 'turn-1' }] });
  await expect(scheduler.runNow(job.id)).rejects.toBeInstanceOf(ScheduleBusyError);
  await end('turn-1');
  await expect(scheduler.runNow(job.id)).rejects.toBeInstanceOf(DailyCapError);
  await expect(scheduler.runNow('s-00000000')).rejects.toBeInstanceOf(UnknownScheduleError);
});

test('run now is refused, with nothing written, when the conversation is busy or the bot is gone', async () => {
  const job = await every(60);
  busyThreads.add('dm-a');
  await expect(scheduler.runNow(job.id)).rejects.toBeInstanceOf(ScheduleBusyError);
  busyThreads.clear();
  bots.delete('a');
  await expect(scheduler.runNow(job.id)).rejects.toBeInstanceOf(ScheduleTargetError);
  expect(schedules.get(job.id)!.runs).toEqual([]);
});

test('a run left as running by a core that stopped is closed as failed when the next core starts', async () => {
  const job = await every(60);
  await go(60);
  const again = new Scheduler({
    schedules, now: () => new Date(now), send: async () => ({ turnId: 'x' }), onTurnEnd: () => () => {},
    botExists: () => true, threadAccepts: () => true, capPerDay: () => 48,
  });
  await again.tick();
  expect(schedules.get(job.id)!.runs[0]).toMatchObject({ outcome: 'failed', reason: 'interrupted', turnId: 'turn-1' });
});

test('the daily cap holds after the history of a schedule passed its last 50 lines', async () => {
  cap = 2;
  const job = await every(15);
  await go(15);
  await end('turn-1');
  await go(30);
  await end('turn-2');
  expect(sent).toHaveLength(2);
  // Skipped lines push the started ones out of the kept history.
  for (let i = 0; i < 50; i += 1) await schedules.record(job.id, { at: at(16), outcome: 'skipped', reason: 'daily_cap' }, { nextRun: schedules.get(job.id)!.nextRun });
  expect(schedules.get(job.id)!.runs.some((run) => run.turnId !== undefined)).toBe(false);
  expect(scheduler.startedToday()).toBe(2);
  await go(45);
  expect(sent).toHaveLength(2);
});
