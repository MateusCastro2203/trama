import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createApp, type AppDeps } from '../../src/api/server.ts';
import { EventBus } from '../../src/core/bus.ts';
import { TurnActiveError } from '../../src/harness/harness.ts';
import { Scheduler, type ScheduleNotice } from '../../src/schedule/scheduler.ts';
import { Schedules } from '../../src/schedule/schedules.ts';

let dir: string;
let app: ReturnType<typeof createApp>;
let schedules: Schedules;
let sent: string[];
let busy: boolean;
let cap: number;
let tellRun: (notice: ScheduleNotice) => void;
const auth = { Authorization: 'Bearer secret', 'content-type': 'application/json' };
const body = (over: Record<string, unknown> = {}) => ({ name: 'Job', botId: 'a', threadId: 'dm-a', prompt: 'do it', when: { kind: 'every', minutes: 60, from: '2026-12-13T00:00:00Z' }, ...over });
const call = (path: string, method = 'GET', json?: unknown, headers: Record<string, string> = auth) =>
  app.request(path, { method, headers, ...(json === undefined ? {} : { body: typeof json === 'string' ? json : JSON.stringify(json) }) });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'trama-api-schedules-'));
  const now = () => new Date('2026-12-13T12:00:00Z');
  schedules = await Schedules.open({ file: join(dir, 'schedules.json'), now });
  sent = [];
  busy = false;
  cap = 48;
  const runWatchers = new Set<(notice: ScheduleNotice) => void>();
  tellRun = (notice) => runWatchers.forEach((watcher) => watcher(notice));
  const scheduler = new Scheduler({
    schedules, now,
    async send(input) {
      if (busy) throw new TurnActiveError(input.threadId);
      sent.push(input.schedule.id);
      return { turnId: `turn-${sent.length}` };
    },
    onTurnEnd: () => () => {},
    botExists: (botId) => botId === 'a' || botId === 'b',
    threadAccepts: (threadId, botId) => threadId === `dm-${botId}`,
    capPerDay: () => cap,
  });
  app = createApp({
    harness: {} as AppDeps['harness'], registry: {} as AppDeps['registry'], drivers: {}, mcpCatalog: {}, bus: new EventBus(), token: 'secret', allowedOrigins: [],
    schedules: {
      store: schedules, scheduler, cap: () => cap,
      refuses: (botId, threadId) => (botId !== 'a' && botId !== 'b' ? 'botId' : threadId !== `dm-${botId}` ? 'threadId' : null),
      onRun: (listener) => { runWatchers.add(listener); return () => runWatchers.delete(listener); },
    },
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test('every route asks for the window token', async () => {
  for (const [path, method] of [['/schedules', 'GET'], ['/schedules', 'POST'], ['/schedules/s-1', 'PUT'], ['/schedules/s-1', 'DELETE'], ['/schedules/s-1/run', 'POST']] as const) {
    expect((await call(path, method, undefined, {})).status).toBe(401);
  }
});

test('a schedule is made, listed with the count of the day, changed and removed', async () => {
  const made = await call('/schedules', 'POST', body());
  expect(made.status).toBe(201);
  const { schedule } = (await made.json()) as { schedule: { id: string; createdBy: string; nextRun: string } };
  expect(schedule).toMatchObject({ createdBy: 'person', nextRun: '2026-12-13T13:00:00.000Z' });
  expect(await (await call('/schedules')).json()).toMatchObject({ schedules: [{ id: schedule.id, name: 'Job' }], today: { started: 0, cap: 48 } });
  const changed = await call(`/schedules/${schedule.id}`, 'PUT', { name: 'Other', enabled: false });
  expect(await changed.json()).toMatchObject({ schedule: { name: 'Other', enabled: false, nextRun: null } });
  expect((await call(`/schedules/${schedule.id}`, 'DELETE')).status).toBe(200);
  expect(await (await call('/schedules')).json()).toMatchObject({ schedules: [] });
});

test('what is refused says which field', async () => {
  const refused = async (json: unknown, id?: string) => {
    const res = await call(id ? `/schedules/${id}` : '/schedules', id ? 'PUT' : 'POST', json);
    expect(res.status).toBe(400);
    return (await res.json()) as { error: string; field?: string };
  };
  expect(await refused(body({ prompt: '' }))).toEqual({ error: 'invalid_schedule', field: 'prompt' });
  expect(await refused(body({ botId: 'ghost', threadId: 'dm-ghost' }))).toEqual({ error: 'invalid_schedule', field: 'botId' });
  expect(await refused(body({ threadId: 'dm-b' }))).toEqual({ error: 'invalid_schedule', field: 'threadId' });
  expect(await refused(body({ createdBy: 'bot' }))).toEqual({ error: 'invalid_schedule', field: 'body' });
  expect(await refused('not json')).toEqual({ error: 'invalid_body' });
  const { schedule } = (await (await call('/schedules', 'POST', body())).json()) as { schedule: { id: string } };
  expect(await refused({ threadId: 'dm-b' }, schedule.id)).toEqual({ error: 'invalid_schedule', field: 'threadId' });
  expect(await refused({ botId: 'b', threadId: 'dm-b', when: { kind: 'every', minutes: 1, from: 'x' } }, schedule.id)).toEqual({ error: 'invalid_schedule', field: 'when' });
  expect(schedules.get(schedule.id)).toMatchObject({ botId: 'a', threadId: 'dm-a' });
  expect((await call('/schedules/s-00000000', 'PUT', { name: 'x' })).status).toBe(404);
  expect((await call('/schedules/s-00000000', 'DELETE')).status).toBe(404);
});

test('run now starts it; busy and over the cap are told apart', async () => {
  const { schedule } = (await (await call('/schedules', 'POST', body())).json()) as { schedule: { id: string } };
  busy = true;
  expect(await (await call(`/schedules/${schedule.id}/run`, 'POST')).json()).toEqual({ error: 'schedule_busy' });
  busy = false;
  cap = 1;
  const ran = await call(`/schedules/${schedule.id}/run`, 'POST');
  expect(ran.status).toBe(202);
  expect(await ran.json()).toEqual({ turnId: 'turn-1' });
  expect(await (await call('/schedules')).json()).toMatchObject({ today: { started: 1, cap: 1 } });
  const other = (await (await call('/schedules', 'POST', body({ name: 'Two', botId: 'b', threadId: 'dm-b' }))).json()) as { schedule: { id: string } };
  const capped = await call(`/schedules/${other.schedule.id}/run`, 'POST');
  expect(capped.status).toBe(429);
  expect(await capped.json()).toEqual({ error: 'daily_cap' });
  expect((await call('/schedules/s-00000000/run', 'POST')).status).toBe(404);
});

test('the event stream tells that the schedules changed and how a run went, as named frames with no conversation text', async () => {
  const stream = await call('/events');
  const reader = stream.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const until = async (needle: string) => {
    while (!text.includes(needle)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
  };
  await until(': connected');
  await call('/schedules', 'POST', body());
  await until('schedules.changed');
  tellRun({ scheduleId: 's-1', name: 'Job', botId: 'a', outcome: 'done' });
  await until('schedule.run');
  await reader.cancel();
  expect(text).toContain('event: schedules.changed\ndata: {}\n\n');
  expect(text).toContain('event: schedule.run\ndata: {"scheduleId":"s-1","name":"Job","botId":"a","outcome":"done"}\n\n');
  expect(text).not.toContain('do it');
});

test('without schedules the routes are not there', async () => {
  const bare = createApp({ harness: {} as AppDeps['harness'], registry: {} as AppDeps['registry'], drivers: {}, mcpCatalog: {}, bus: new EventBus(), token: 'secret', allowedOrigins: [] });
  expect((await bare.request('/schedules', { headers: auth })).status).toBe(404);
});
