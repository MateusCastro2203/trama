import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CanonicalEvent } from '../../src/core/events.ts';
import { Approvals } from '../../src/gateway/approvals.ts';
import { Gateway } from '../../src/gateway/gateway.ts';
import { internalTools, SCHEDULES_PER_BOT } from '../../src/gateway/internal-tools.ts';
import type { TurnGrant } from '../../src/gateway/tokens.ts';
import { INTERNAL_ALWAYS_ASK, INTERNAL_TOOLS, type BotConfig } from '../../src/registry/registry.ts';
import { Schedules } from '../../src/schedule/schedules.ts';

let dir: string;
let schedules: Schedules;
let approvals: Approvals;
let gateway: Gateway;
let events: CanonicalEvent[];

const TOOLS = ['schedule_task', 'list_schedules', 'cancel_schedule'] as const;
const bot = (id: string, change: Partial<BotConfig> = {}): BotConfig => ({
  id, name: id.toUpperCase(), instructions: '', model: 'eng/m', mcpServers: [], internalTools: [...TOOLS], sensitiveTools: [], allowedEngines: [], ...change,
});
const grant = (change: Partial<TurnGrant> = {}): TurnGrant => ({ threadId: 'dm-a', turnId: 't1', botId: 'a', rootTurnId: 't1', depth: 0, signal: new AbortController().signal, ...change });
const task = (over: Record<string, unknown> = {}) => ({ name: 'Remind', prompt: 'Remind me of the meeting.', when: { kind: 'once', at: '2026-12-14T09:00:00Z' }, ...over });
const call = (name: string, args: unknown, g: TurnGrant = grant()) => gateway.callTool(g, name, args, g.signal);
/** Calls a tool that waits for approval, and gives the answer the person gives. */
const approved = async (name: string, args: unknown, decision: 'approve' | 'deny' = 'approve', g: TurnGrant = grant()) => {
  const result = call(name, args, g);
  await vi.waitFor(() => expect(approvals.pending(g.threadId)).toHaveLength(1));
  approvals.decide(g.threadId, approvals.pending(g.threadId)[0]!, decision);
  return result;
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'trama-bot-schedules-'));
  schedules = await Schedules.open({ file: join(dir, 'schedules.json'), now: () => new Date('2026-12-13T12:00:00Z') });
  approvals = new Approvals();
  events = [];
  const bots = [bot('a'), bot('b')];
  const source = { list: () => bots, get: (id: string) => bots.find((b) => b.id === id) ?? null };
  const threads = { get: (id: string) => (id === 'g-room' ? { botIds: ['a', 'b'] } : null) };
  const harness = { runChildTurn: async () => '', history: async () => [], postToThread: async () => {} };
  gateway = new Gateway({
    bots: source,
    connectors: { listTools: async () => [], callTool: async () => ({ text: '', isError: true }), recycle: async () => {} },
    internal: internalTools({ harness, bots: source, threads, schedules }),
    catalog: [],
    emit: async (event) => void events.push(event),
    approvals,
    threads,
  });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test('the three tools exist, and only schedule_task always asks', () => {
  for (const tool of TOOLS) expect(INTERNAL_TOOLS).toContain(tool);
  expect(INTERNAL_ALWAYS_ASK).toEqual(['schedule_task']);
});

test('schedule_task waits for the person even on a bot with no marks, and creates only after the approval', async () => {
  const result = call('schedule_task', task());
  await vi.waitFor(() => expect(approvals.pending('dm-a')).toHaveLength(1));
  expect(schedules.list()).toEqual([]);
  approvals.decide('dm-a', approvals.pending('dm-a')[0]!, 'approve');
  const outcome = await result;
  expect(outcome.isError).toBe(false);
  expect(schedules.list()).toEqual([expect.objectContaining({ name: 'Remind', botId: 'a', threadId: 'dm-a', createdBy: 'bot', nextRun: '2026-12-14T09:00:00.000Z' })]);
  expect(outcome.text).toContain(schedules.list()[0]!.id);
  expect(events.map((e) => e.type)).toContain('tool.approved');
});

test('denied, nothing is made', async () => {
  const outcome = await approved('schedule_task', task(), 'deny');
  expect(outcome.isError).toBe(true);
  expect(schedules.list()).toEqual([]);
});

test('it is refused, before anybody is asked, where a schedule cannot come from', async () => {
  const refused = async (g: TurnGrant, args: unknown = task()) => {
    const outcome = await call('schedule_task', args, g);
    expect(outcome.isError).toBe(true);
    expect(approvals.pending(g.threadId)).toEqual([]);
    return outcome.text;
  };
  expect(await refused(grant({ depth: 1, turnId: 't2' }))).toMatch(/delegated/);
  expect(await refused(grant({ scheduleId: 's-0000abcd' }))).toMatch(/schedule/);
  expect(await refused(grant({ threadId: 'dm-b' }))).toMatch(/conversation/);
  expect(schedules.list()).toEqual([]);
});

test('in a group it is made for that group', async () => {
  await approved('schedule_task', task(), 'approve', grant({ threadId: 'g-room' }));
  expect(schedules.list()[0]).toMatchObject({ botId: 'a', threadId: 'g-room' });
});

test('a bad request is told to the model in words, after the approval, and nothing is made', async () => {
  const outcome = await approved('schedule_task', task({ when: { kind: 'every', minutes: 5, from: '2026-12-13T00:00:00Z' } }));
  expect(outcome).toEqual({ text: expect.stringMatching(/when/), isError: true });
  expect(schedules.list()).toEqual([]);
});

test('a bot has a limit of schedules', async () => {
  for (let n = 0; n < SCHEDULES_PER_BOT; n += 1) await schedules.create({ ...task({ name: `n${n}` }), botId: 'a', threadId: 'dm-a' }, 'bot');
  const outcome = await call('schedule_task', task());
  expect(outcome.isError).toBe(true);
  expect(outcome.text).toMatch(String(SCHEDULES_PER_BOT));
});

test('list_schedules shows the bot its own schedules only', async () => {
  const mine = await schedules.create({ ...task(), botId: 'a', threadId: 'dm-a' }, 'person');
  await schedules.create({ ...task({ name: 'Theirs' }), botId: 'b', threadId: 'dm-b' }, 'bot');
  const outcome = await call('list_schedules', {});
  expect(outcome.isError).toBe(false);
  expect(outcome.text).toContain(mine.id);
  expect(outcome.text).toContain('Remind');
  expect(outcome.text).not.toContain('Theirs');
  expect((await call('list_schedules', {}, grant({ botId: 'b', threadId: 'dm-b' }))).text).not.toContain(mine.id);
});

test('cancel_schedule removes only one the bot made itself', async () => {
  const own = await schedules.create({ ...task(), botId: 'a', threadId: 'dm-a' }, 'bot');
  const person = await schedules.create({ ...task({ name: 'Person' }), botId: 'a', threadId: 'dm-a' }, 'person');
  const other = await schedules.create({ ...task({ name: 'Other' }), botId: 'b', threadId: 'dm-b' }, 'bot');
  expect((await call('cancel_schedule', { id: person.id })).isError).toBe(true);
  expect((await call('cancel_schedule', { id: other.id })).isError).toBe(true);
  expect((await call('cancel_schedule', { id: 's-00000000' })).isError).toBe(true);
  expect((await call('cancel_schedule', { id: own.id })).isError).toBe(false);
  expect(schedules.list().map((s) => s.id)).toEqual([person.id, other.id]);
});
