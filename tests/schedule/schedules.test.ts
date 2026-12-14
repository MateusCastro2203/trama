import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { InvalidScheduleError, PROMPT_MAX_CHARS, RUNS_KEPT, Schedules, UnknownScheduleError } from '../../src/schedule/schedules.ts';

let dir: string;
let file: string;
let now = new Date('2026-12-13T12:00:00Z');
const open = () => Schedules.open({ file, now: () => now });
const input = (over: Record<string, unknown> = {}) => ({
  name: 'Notes summary',
  botId: 'tars',
  threadId: 'dm-tars',
  prompt: 'Summarise the notes of yesterday.',
  when: { kind: 'every', minutes: 60, from: '2026-12-13T00:00:00Z' },
  ...over,
});
const field = async (work: Promise<unknown>) => {
  const error = await work.then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(InvalidScheduleError);
  return (error as InvalidScheduleError).field;
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'trama-schedules-'));
  file = join(dir, 'schedules.json');
  now = new Date('2026-12-13T12:00:00Z');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test('a new schedule gets an id, its next run, and is on', async () => {
  const schedules = await open();
  const made = await schedules.create(input(), 'person');
  expect(made).toMatchObject({ name: 'Notes summary', botId: 'tars', threadId: 'dm-tars', enabled: true, createdBy: 'person', lastRun: null, nextRun: '2026-12-13T13:00:00.000Z', runs: [] });
  expect(made.id).toMatch(/^s-[0-9a-f]{8}$/);
  expect(schedules.list()).toEqual([made]);
  expect(schedules.get(made.id)).toEqual(made);
  expect(schedules.get('s-00000000')).toBeNull();
});

test('what was made is read back from disk, from a file only its owner reads', async () => {
  const made = await (await open()).create(input(), 'bot');
  expect((await open()).list()).toEqual([made]);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
});

test('each field is refused by its name', async () => {
  const schedules = await open();
  expect(await field(schedules.create(input({ name: '' }), 'person'))).toBe('name');
  expect(await field(schedules.create(input({ name: 'a\nb' }), 'person'))).toBe('name');
  expect(await field(schedules.create(input({ name: 'x'.repeat(81) }), 'person'))).toBe('name');
  expect(await field(schedules.create(input({ prompt: '   ' }), 'person'))).toBe('prompt');
  expect(await field(schedules.create(input({ prompt: 'x'.repeat(PROMPT_MAX_CHARS + 1) }), 'person'))).toBe('prompt');
  expect(await field(schedules.create(input({ threadId: 'Not A Thread' }), 'person'))).toBe('threadId');
  expect(await field(schedules.create(input({ botId: '' }), 'person'))).toBe('botId');
  expect(await field(schedules.create(input({ when: { kind: 'every', minutes: 5, from: '2026-12-13T00:00:00Z' } }), 'person'))).toBe('when');
  expect(await field(schedules.create(input({ surprise: true }), 'person'))).toBe('body');
  expect(await field(schedules.create('not an object', 'person'))).toBe('body');
  expect(schedules.list()).toEqual([]);
});

test('a prompt of the longest size is kept whole, with nothing trimmed', async () => {
  const prompt = `  ${'x'.repeat(PROMPT_MAX_CHARS - 4)}  `;
  expect((await (await open()).create(input({ prompt }), 'person')).prompt).toBe(prompt);
});

test('a time that already passed, switched off, is kept with no next run', async () => {
  const made = await (await open()).create(input({ when: { kind: 'once', at: '2026-12-13T11:00:00Z' }, enabled: false }), 'person');
  expect(made.nextRun).toBeNull();
});

test('changing when it runs sets the next run again; the rest stays', async () => {
  const schedules = await open();
  const made = await schedules.create(input(), 'person');
  const changed = await schedules.update(made.id, { when: { kind: 'once', at: '2026-12-20T09:00:00Z' }, name: 'Later' });
  expect(changed).toMatchObject({ id: made.id, name: 'Later', prompt: made.prompt, nextRun: '2026-12-20T09:00:00.000Z' });
  expect(await field(schedules.update(made.id, { createdBy: 'person' }))).toBe('body');
  expect(await field(schedules.update(made.id, { prompt: '' }))).toBe('prompt');
  await expect(schedules.update('s-00000000', { name: 'x' })).rejects.toBeInstanceOf(UnknownScheduleError);
});

test('switched off it has no next run; switched on again it has one and the reason it was paused is gone', async () => {
  const schedules = await open();
  const made = await schedules.create(input(), 'person');
  await schedules.record(made.id, { at: now.toISOString(), outcome: 'skipped', reason: 'bot_removed' }, { nextRun: null, enabled: false, pausedReason: 'bot_removed' });
  expect(schedules.get(made.id)).toMatchObject({ enabled: false, pausedReason: 'bot_removed', nextRun: null });
  now = new Date('2026-12-14T00:30:00Z');
  const back = await schedules.update(made.id, { enabled: true });
  expect(back.nextRun).toBe('2026-12-14T01:00:00.000Z');
  expect(back.pausedReason).toBeUndefined();
  expect((await schedules.update(made.id, { enabled: false })).nextRun).toBeNull();
});

test('runs are kept newest first, and only the newest ones', async () => {
  const schedules = await open();
  const made = await schedules.create(input(), 'person');
  for (let n = 0; n <= RUNS_KEPT; n += 1) {
    await schedules.record(made.id, { at: new Date(now.getTime() + n * 60_000).toISOString(), outcome: 'done', turnId: `t${n}` }, { lastRun: now.toISOString(), nextRun: null });
  }
  const { runs } = schedules.get(made.id)!;
  expect(runs).toHaveLength(RUNS_KEPT);
  expect(runs[0]!.turnId).toBe(`t${RUNS_KEPT}`);
  expect(runs.at(-1)!.turnId).toBe('t1');
});

test('removing leaves the others; removing what is not there is an error', async () => {
  const schedules = await open();
  const one = await schedules.create(input(), 'person');
  const two = await schedules.create(input({ name: 'Other' }), 'person');
  await schedules.remove(one.id);
  expect(schedules.list().map((schedule) => schedule.id)).toEqual([two.id]);
  await expect(schedules.remove(one.id)).rejects.toBeInstanceOf(UnknownScheduleError);
});

test('a file that cannot be read is moved aside, never written over', async () => {
  await writeFile(file, '{ "version": 1, "schedules": [ { "id": 7 } ] }');
  const schedules = await open();
  expect(schedules.list()).toEqual([]);
  expect(await readFile(`${file}.broken`, 'utf8')).toContain('"id": 7');
});

test('changes asked at the same moment are all kept', async () => {
  const schedules = await open();
  await Promise.all(Array.from({ length: 8 }, (_, n) => schedules.create(input({ name: `n${n}` }), 'person')));
  expect((await open()).list().map((schedule) => schedule.name).sort()).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7']);
});

test('every change is told to who listens, until they stop listening', async () => {
  const schedules = await open();
  let heard = 0;
  const stop = schedules.onChange(() => { heard += 1; });
  const made = await schedules.create(input(), 'person');
  await schedules.update(made.id, { name: 'x' });
  await schedules.record(made.id, { at: now.toISOString(), outcome: 'done' }, { nextRun: null });
  await schedules.remove(made.id);
  expect(heard).toBe(4);
  stop();
  await schedules.create(input(), 'person');
  expect(heard).toBe(4);
});

test('what is handed out is a copy: changing it changes nothing', async () => {
  const schedules = await open();
  const made = await schedules.create(input(), 'person');
  made.name = 'changed outside';
  made.runs.push({ at: 'x', outcome: 'done' });
  expect(schedules.get(made.id)).toMatchObject({ name: 'Notes summary', runs: [] });
});

test('the runs started each day are counted apart from the history, and kept on disk', async () => {
  const schedules = await open();
  const made = await schedules.create(input(), 'person');
  for (let i = 0; i < 3; i += 1) await schedules.record(made.id, { at: now.toISOString(), outcome: 'running', turnId: `t${i}` }, { nextRun: null });
  for (let i = 0; i < RUNS_KEPT; i += 1) await schedules.record(made.id, { at: now.toISOString(), outcome: 'skipped', reason: 'daily_cap' }, { nextRun: null });
  expect(schedules.startedOn(now)).toBe(3);
  expect((await open()).startedOn(now)).toBe(3);
  expect(schedules.startedOn(new Date(now.getTime() + 86_400_000))).toBe(0);
});

test('a time that already passed is refused: a schedule that can never run is not made', async () => {
  const schedules = await open();
  expect(await field(schedules.create(input({ when: { kind: 'once', at: '2026-12-13T11:00:00Z' } }), 'person'))).toBe('when');
  const later = await schedules.create(input({ when: { kind: 'once', at: '2026-12-13T13:00:00Z' } }), 'person');
  now = new Date('2026-12-13T14:00:00Z');
  // Switching it back on after its time, or moving it to a past time, is refused too.
  await schedules.update(later.id, { enabled: false });
  expect(await field(schedules.update(later.id, { enabled: true }))).toBe('when');
  // Switched off, a past time is kept as it is.
  expect((await schedules.update(later.id, { name: 'Renamed' })).enabled).toBe(false);
});
