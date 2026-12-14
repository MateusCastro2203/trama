import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Profile } from '../../src/registry/profile.ts';
import { createApp } from '../../src/api/server.ts';
import { EventBus } from '../../src/core/bus.ts';
import type { CanonicalEvent } from '../../src/core/events.ts';
import { ThreadStore } from '../../src/core/store.ts';
import { FakeDriver } from '../../src/drivers/fake.ts';
import type { Driver } from '../../src/drivers/driver.ts';
import { Approvals } from '../../src/gateway/approvals.ts';
import { TurnTokens } from '../../src/gateway/tokens.ts';
import { Harness, type BotConfig } from '../../src/harness/harness.ts';
import { BotRegistry, MAX_BOTS } from '../../src/registry/registry.ts';
import { MAX_THREADS, ThreadRegistry } from '../../src/registry/threads.ts';
import { installTeam, loadExampleTeam } from '../../src/team/example-team.ts';

import type { ModelTable } from '../../src/router/models.ts';
import { RateLimits } from '../../src/router/router.ts';
const flatScores = (score: number) => ({ conversation: score, extraction: score, synthesis: score, code: score, reasoning: score });
const MODEL_TABLE: ModelTable = {
  minScore: { low: 50, medium: 70, high: 85 },
  models: [
    { model: 'fake/fast', costWeight: 1, source: 'test', scores: flatScores(60) },
    { model: 'fake/careful', costWeight: 5, source: 'test', scores: flatScores(90) },
  ],
};
const TOKEN = 'test-token';
const ORIGIN = 'http://localhost:5173';
const auth = { Authorization: `Bearer ${TOKEN}` };

const bots: BotConfig[] = [
  { id: 'a', name: 'Bot A', instructions: '', model: 'fake/fast', mcpServers: [], internalTools: [], sensitiveTools: [], allowedEngines: [] },
  { id: 'b', name: 'Bot B', instructions: '', model: 'fake/careful', mcpServers: [], internalTools: [], sensitiveTools: [], allowedEngines: [] },
];
const notesEntry: import('../../src/registry/mcp-catalog.ts').McpServerEntry = {
  name: 'notes',
  description: { pt: 'Notas', en: 'Notes' },
  command: '/secret/bin/node',
  args: ['/secret/path/notes.mjs'],
  env: { NOTES_DIR: '/secret/notes' },
};

let root: string;
let bus: EventBus;
let harness: Harness;
let registry: BotRegistry;
let threads: ThreadRegistry;
let probes: number;
let tokens: TurnTokens;
let approvals: Approvals;
let connectorTools: (name: string) => Promise<{ name: string; description: string; inputSchema: Record<string, unknown> }[]>;
let app: ReturnType<typeof createApp>;

async function build(delayMs = 0, limit?: BotConfig[]) {
  bus = new EventBus();
  probes = 0;
  const fake = new FakeDriver({
    delayMs,
    replies: [{ match: '^long', chunks: Array.from({ length: 30 }, (_, i) => `w${i} `) }],
  });
  const missing: Driver = {
    id: 'missing',
    async probe() {
      probes += 1;
      return { installed: false, loggedIn: false, models: [] };
    },
    async *runTurn() {},
  };
  const broken: Driver = {
    id: 'broken',
    async probe() {
      throw new Error('probe exploded');
    },
    async *runTurn() {},
  };
  const drivers = { fake, missing, broken };
  registry = await BotRegistry.open({
    file: join(root, `bots-${Math.random().toString(36).slice(2)}.json`),
    defaults: limit ?? bots,
    engines: () => ({ fake: ['fast', 'careful'] }),
    mcpServers: ['notes'],
  });
  threads = await ThreadRegistry.open({ file: join(root, `threads-${Math.random().toString(36).slice(2)}.json`), botIds: () => registry.list().map((b) => b.id) });
  tokens = new TurnTokens();
  approvals = new Approvals();
  connectorTools = async () => [{ name: 'read_note', description: 'Reads a note', inputSchema: { secret: '/secret/schema' } }];
  harness = new Harness({
    bus,
    store: new ThreadStore(root),
    drivers,
    bots: registry,
    tokens,
    threads,
    router: { table: async () => MODEL_TABLE, available: async () => ({ fake: ['fast', 'careful'] }), rateLimits: new RateLimits() },
  });
  app = createApp({
    harness,
    bus,
    registry,
    threads,
    drivers,
    mcpCatalog: { notes: notesEntry },
    token: TOKEN,
    allowedOrigins: [ORIGIN],
    approvals,
    listConnectorTools: (name) => connectorTools(name),
    models: async () => MODEL_TABLE,
    exampleTeam: async () =>
      installTeam(await loadExampleTeam(join(process.cwd(), 'config/example-team.json')), { suffix: '', model: null }, {
        existing: () => registry.list(),
        create: (input) => registry.create(input),
      }),
    gateway: { tokens, gateway: { listTools: async () => [], callTool: async () => ({ text: 'ran', isError: false }) } },
  });
}

function send(method: 'PUT' | 'DELETE', path: string, body?: unknown, headers: Record<string, string> = auth) {
  return app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function post(path: string, body: unknown, headers: Record<string, string> = auth) {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** Reads an SSE response until `until` returns true, then closes the connection. */
async function readSse(res: Response, until: (events: CanonicalEvent[]) => boolean) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: CanonicalEvent[] = [];
  let raw = '';
  let buffer = '';
  while (!until(events)) {
    const { value, done } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    raw += chunk;
    buffer += chunk;
    let cut: number;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      if (frame.startsWith('data: ')) events.push(JSON.parse(frame.slice(6)));
    }
  }
  await reader.cancel();
  return { events, raw };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'trama-api-'));
  await build();
});

afterEach(async () => {
  await harness.idle();
  await rm(root, { recursive: true, force: true });
});

describe('two tokens, two worlds', () => {
  const grant = { threadId: 'dm-a', turnId: 't1', botId: 'a', rootTurnId: 't1', depth: 0, signal: new AbortController().signal };
  const list = (headers: Record<string, string>) =>
    app.request('/mcp', { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });

  test('the window token does not open the gateway', async () => {
    expect((await list(auth)).status).toBe(401);
  });

  test('a turn token opens the gateway and nothing else', async () => {
    const turn = { Authorization: `Bearer ${tokens.issue(grant)}` };
    expect((await list(turn)).status).toBe(200);
    for (const path of ['/bots', '/engines', '/threads/dm-a/events', '/events']) {
      expect((await app.request(path, { headers: turn })).status).toBe(401);
    }
    expect((await post('/bots', { name: 'X', instructions: '', model: 'fake/fast', mcpServers: [] }, turn)).status).toBe(401);
    expect((await send('DELETE', '/bots/a', undefined, turn)).status).toBe(401);
  });

  test('the gateway never answers a page: no CORS headers, preflight refused, Origin refused', async () => {
    const preflight = await app.request('/mcp', {
      method: 'OPTIONS',
      headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization' },
    });
    expect(preflight.status).toBe(405);
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();

    const fromPage = await list({ Authorization: `Bearer ${tokens.issue(grant)}`, Origin: ORIGIN });
    expect(fromPage.status).toBe(403);
    expect(fromPage.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('auth', () => {
  test('GET /health answers without a token', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  test.each(['/bots', '/threads/dm-a/events', '/events'])('GET %s without a token → 401', async (path) => {
    const res = await app.request(path);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  test.each(['Bearer wrong', 'Bearer ', 'Basic test-token', 'test-token', `Bearer ${TOKEN}x`])(
    'Authorization %j → 401',
    async (value) => {
      const res = await app.request('/bots', { headers: { Authorization: value } });
      expect(res.status).toBe(401);
    },
  );

  test('POST without a token → 401 and no turn starts', async () => {
    const res = await post('/threads/dm-a/messages', { botId: 'a', text: 'hi' }, {});
    expect(res.status).toBe(401);
    expect(await harness.history('dm-a')).toEqual([]);
  });
});

describe('bots and history', () => {
  test('GET /bots lists the bots', async () => {
    const res = await app.request('/bots', { headers: auth });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ bots });
  });

  test('GET events of a thread with no history returns an empty list', async () => {
    const res = await app.request('/threads/dm-a/events', { headers: auth });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ events: [] });
  });

  test.each(['..%2Fx', 'A', 'a%2Fb', 'a.b'])('GET events with threadId %s → 400', async (id) => {
    const res = await app.request(`/threads/${id}/events`, { headers: auth });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_thread_id' });
  });
});

describe('messages', () => {
  test('POST message → 202 and the turn shows up in GET events', async () => {
    const res = await post('/threads/dm-a/messages', { botId: 'a', text: 'hello' });
    expect(res.status).toBe(202);
    const { turnId } = (await res.json()) as { turnId: string };
    expect(turnId).toMatch(/^[0-9a-f-]{36}$/);

    await harness.idle();
    const history = await app.request('/threads/dm-a/events', { headers: auth });
    const { events } = (await history.json()) as { events: CanonicalEvent[] };
    expect(events[0]).toMatchObject({ type: 'user.message', data: { text: 'hello' } });
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed', turnId });
  });

  test.each([
    {},
    { botId: 'a' },
    { text: 'hi' },
    { botId: 'a', text: '' },
    { botId: 'a', text: '   \n ' },
    { botId: 5, text: 'hi' },
    { botId: 'a', text: 'x'.repeat(200_001) },
    [],
    'not json at all',
  ])('body %j → 400 invalid_body', async (body) => {
    const res = await post('/threads/dm-a/messages', body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_body' });
    expect(await harness.history('dm-a')).toEqual([]);
  });

  test('an unknown bot → 404', async () => {
    const res = await post('/threads/dm-a/messages', { botId: 'nobody', text: 'hi' });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'unknown_bot' });
  });

  test('a thread with an active turn → 409', async () => {
    await build(10);
    await post('/threads/dm-a/messages', { botId: 'a', text: 'long story' });
    const res = await post('/threads/dm-a/messages', { botId: 'a', text: 'again' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'turn_active' });
  });

  test.each(['..%2Fx', 'A', 'a%2Fb'])('POST message with threadId %s → 400', async (id) => {
    const res = await post(`/threads/${id}/messages`, { botId: 'a', text: 'hi' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_thread_id' });
  });

  test('the message text is stored exactly as sent, without trimming', async () => {
    await post('/threads/dm-a/messages', { botId: 'a', text: '  spaced  ' });
    await harness.idle();
    const events = await harness.history('dm-a');
    expect(events[0]!.data).toEqual({ text: '  spaced  ', to: 'a' });
  });
});

describe('cancel', () => {
  test('cancelling an active turn → cancelled true', async () => {
    await build(10);
    const sent = await post('/threads/dm-a/messages', { botId: 'a', text: 'long story' });
    const { turnId } = (await sent.json()) as { turnId: string };

    const res = await post(`/turns/${turnId}/cancel`, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ cancelled: true });

    await harness.idle();
    const events = await harness.history('dm-a');
    expect(events.at(-1)).toMatchObject({ type: 'turn.failed', data: { code: 'cancelled' } });
  });

  test('cancelling a turn that does not exist → cancelled false', async () => {
    const res = await post('/turns/never-existed/cancel', {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ cancelled: false });
  });
});

describe('SSE', () => {
  test('GET /events delivers the events of a turn as data lines', async () => {
    const res = await app.request('/events', { headers: auth });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reading = readSse(res, (events) => events.some((e) => e.type === 'turn.completed'));
    await post('/threads/dm-a/messages', { botId: 'a', text: 'hello there' });
    const { events, raw } = await reading;

    expect(events.map((e) => e.type)).toEqual([
      'user.message',
      'turn.started',
      'text.delta',
      'text.delta',
      'text.delta',
      'text.done',
      'turn.usage',
      'turn.completed',
    ]);
    expect(events).toEqual(await harness.history('dm-a'));
    expect(raw.startsWith(': connected\n\n')).toBe(true);
  });

  test('closing the SSE connection removes the bus subscription', async () => {
    const before = bus.listenerCount;
    const res = await app.request('/events', { headers: auth });
    const reader = res.body!.getReader();
    await reader.read();
    expect(bus.listenerCount).toBe(before + 1);

    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(bus.listenerCount).toBe(before);
  });

  test('two SSE clients both receive every event', async () => {
    const first = await app.request('/events', { headers: auth });
    const second = await app.request('/events', { headers: auth });
    const done = (events: CanonicalEvent[]) => events.some((e) => e.type === 'turn.completed');
    const readings = Promise.all([readSse(first, done), readSse(second, done)]);

    await post('/threads/dm-a/messages', { botId: 'a', text: 'hello' });
    const [a, b] = await readings;

    expect(a.events).toEqual(b.events);
    expect(a.events.length).toBeGreaterThan(3);
  });
});

describe('CORS and fallbacks', () => {
  test('an allowed origin gets the CORS header', async () => {
    const res = await app.request('/bots', { headers: { ...auth, Origin: ORIGIN } });
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
  });

  test('an origin outside the list gets no CORS header', async () => {
    const res = await app.request('/bots', { headers: { ...auth, Origin: 'https://evil.example' } });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  test('a preflight from an allowed origin passes without a token and allows Authorization', async () => {
    const res = await app.request('/threads/dm-a/messages', {
      method: 'OPTIONS',
      headers: {
        Origin: ORIGIN,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(res.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('authorization');
  });

  test('an unknown route → 404 not_found', async () => {
    const res = await app.request('/nope', { headers: auth });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
});

describe('managing bots', () => {
  const valid = { name: 'Helper', instructions: 'help', model: 'fake/fast', mcpServers: ['notes'], internalTools: [], sensitiveTools: [], allowedEngines: [] };

  test('POST /bots creates a bot that is then listed and can answer', async () => {
    const res = await post('/bots', valid);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ bot: { id: 'helper', ...valid } });

    const listed = (await (await app.request('/bots', { headers: auth })).json()) as { bots: BotConfig[] };
    expect(listed.bots.map((bot) => bot.id)).toEqual(['a', 'b', 'helper']);
    expect((await post('/threads/dm-helper/messages', { botId: 'helper', text: 'hi' })).status).toBe(202);
  });

  test('PUT /bots/:id replaces everything but the id', async () => {
    const res = await send('PUT', '/bots/a', { ...valid, name: 'Renamed' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ bot: { id: 'a', ...valid, name: 'Renamed' } });
    expect(registry.get('a')!.name).toBe('Renamed');
  });

  test('DELETE /bots/:id removes the bot and keeps its conversation on disk', async () => {
    await post('/threads/dm-a/messages', { botId: 'a', text: 'hi' });
    await harness.idle();

    const res = await send('DELETE', '/bots/a');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
    expect(registry.get('a')).toBeNull();
    expect((await harness.history('dm-a')).length).toBeGreaterThan(0);
    expect((await post('/threads/dm-a/messages', { botId: 'a', text: 'hi' })).status).toBe(404);
  });

  test.each([
    ['name', { name: '  ' }],
    ['name', { name: 'bot a' }],
    ['instructions', { instructions: 'x'.repeat(20_001) }],
    ['model', { model: 'fake/huge' }],
    ['model', { model: 'missing/x' }],
    ['mcpServers', { mcpServers: ['nope'], internalTools: [], sensitiveTools: [], allowedEngines: [] }],
  ])('a bad %s → 400 invalid_bot naming the field', async (field, change) => {
    for (const res of [await post('/bots', { ...valid, ...change }), await send('PUT', '/bots/b', { ...valid, ...change })]) {
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_bot', field });
    }
    expect(registry.list()).toEqual(bots);
  });

  test.each([
    ['a missing field', { name: 'x', instructions: '', model: 'fake/fast' }],
    ['an extra field', { ...valid, id: 'chosen' }],
    ['a command smuggled in', { ...valid, command: '/bin/sh' }],
    ['servers as objects', { ...valid, mcpServers: [{ name: 'x', command: '/bin/sh' }], internalTools: [], sensitiveTools: [], allowedEngines: [] }],
    ['a number for the name', { ...valid, name: 7 }],
    ['not an object', 'hello'],
    ['broken JSON', '{"name":'],
  ])('a body with %s → 400 invalid_body and nothing changes', async (_name, body) => {
    for (const res of [await post('/bots', body), await app.request('/bots/a', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...auth },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })]) {
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_body' });
    }
    expect(registry.list()).toEqual(bots);
  });

  test('PUT and DELETE of an unknown bot → 404', async () => {
    for (const res of [await send('PUT', '/bots/ghost', valid), await send('DELETE', '/bots/ghost')]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'unknown_bot' });
    }
  });

  test('the 51st bot → 409 bot_limit', async () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ id: `b${i}`, name: `B${i}`, instructions: '', model: 'fake/fast', mcpServers: [], internalTools: [], sensitiveTools: [], allowedEngines: [] }));
    await build(0, many);
    const res = await post('/bots', valid);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'bot_limit' });
  });

  test('editing or deleting a bot with a turn running → 409 bot_busy and the bot is untouched', async () => {
    await build(10);
    const { turnId } = (await (await post('/threads/dm-a/messages', { botId: 'a', text: 'long one' })).json()) as { turnId: string };

    for (const res of [await send('PUT', '/bots/a', valid), await send('DELETE', '/bots/a')]) {
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'bot_busy' });
    }
    expect(registry.get('a')).toEqual(bots[0]);
    expect((await send('PUT', '/bots/b', valid)).status).toBe(200);

    await post(`/turns/${turnId}/cancel`, {});
    await harness.idle();
    expect((await send('DELETE', '/bots/a')).status).toBe(200);
  });

  test.each([
    ['POST', '/bots'],
    ['PUT', '/bots/a'],
    ['DELETE', '/bots/a'],
    ['GET', '/engines'],
    ['GET', '/mcp-servers'],
  ])('%s %s without a token → 401 and nothing changes', async (method, path) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(method === 'GET' || method === 'DELETE' ? {} : { body: JSON.stringify(valid) }),
    });
    expect(res.status).toBe(401);
    expect(registry.list()).toEqual(bots);
  });

  test('the preflight allows PUT and DELETE from the window', async () => {
    const res = await app.request('/bots/a', {
      method: 'OPTIONS',
      headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'DELETE' },
    });
    const allowed = res.headers.get('access-control-allow-methods') ?? '';
    expect(allowed).toContain('PUT');
    expect(allowed).toContain('DELETE');
  });
});

describe('internal tools of a bot', () => {
  const body = { name: 'Boss', instructions: '', model: 'fake/fast', mcpServers: [] };

  test('GET /internal-tools lists what a bot can be given', async () => {
    const res = await app.request('/internal-tools', { headers: auth });
    expect(await res.json()).toEqual({ tools: ['delegate', 'read_thread', 'post_to_thread', 'schedule_task', 'list_schedules', 'cancel_schedule'] });
    expect((await app.request('/internal-tools')).status).toBe(401);
  });

  test('a bot is created and edited with internal tools; leaving them out means none', async () => {
    const created = await post('/bots', { ...body, internalTools: ['delegate'], sensitiveTools: [], allowedEngines: [] });
    expect(created.status).toBe(201);
    expect(((await created.json()) as { bot: BotConfig }).bot.internalTools).toEqual(['delegate']);
    const edited = await send('PUT', '/bots/boss', body);
    expect(((await edited.json()) as { bot: BotConfig }).bot.internalTools).toEqual([]);
  });

  test.each([[['fly']], [['delegate', 'delegate']], ['delegate'], [[{}]]])('internalTools %j → 400 naming the field', async (internalTools) => {
    const res = await post('/bots', { ...body, internalTools });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringMatching(/invalid_(bot|body)/) });
  });
});

describe('engines and MCP servers', () => {
  test('GET /engines reports each driver; one whose probe throws counts as not installed', async () => {
    const res = await app.request('/engines', { headers: auth });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      engines: [
        { id: 'fake', installed: true, loggedIn: true, models: ['fast', 'careful'] },
        { id: 'missing', installed: false, loggedIn: false, models: [] },
        { id: 'broken', installed: false, loggedIn: false, models: [] },
      ],
    });
  });

  test('GET /engines twice in a row probes each driver once', async () => {
    await Promise.all([app.request('/engines', { headers: auth }), app.request('/engines', { headers: auth })]);
    await app.request('/engines', { headers: auth });
    expect(probes).toBe(1);
  });

  test('GET /engines?fresh=1 probes again: the person just logged in and asked to check', async () => {
    await app.request('/engines', { headers: auth });
    const res = await app.request('/engines?fresh=1', { headers: auth });
    expect(res.status).toBe(200);
    expect(probes).toBe(2);
    await app.request('/engines', { headers: auth });
    expect(probes).toBe(2);
  });

  test('an engine that says its version has it passed on, as one short line', async () => {
    const versioned = createApp({
      harness, bus, registry, mcpCatalog: {}, token: TOKEN, allowedOrigins: [],
      drivers: { v: { id: 'v', async probe() { return { installed: true, loggedIn: true, models: [], version: '2.1.0 (Claude Code)' }; }, async *runTurn() {} } },
    });
    expect(await (await versioned.request('/engines', { headers: auth })).json()).toEqual({ engines: [{ id: 'v', installed: true, loggedIn: true, models: [], version: '2.1.0 (Claude Code)' }] });
  });

  test('GET /models/file says where the table the person edits is; 404 without one', async () => {
    expect((await app.request('/models/file', { headers: auth })).status).toBe(404);
    const withFile = createApp({ harness, bus, registry, drivers: {}, mcpCatalog: {}, token: TOKEN, allowedOrigins: [], modelsFile: '/home/me/.trama/models.yaml' });
    expect(await (await withFile.request('/models/file', { headers: auth })).json()).toEqual({ file: '/home/me/.trama/models.yaml' });
    expect((await withFile.request('/models/file')).status).toBe(401);
  });

  test('GET /mcp-servers lists a built-in server by name and description and never its command, arguments or paths', async () => {
    const res = await app.request('/mcp-servers', { headers: auth });
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ servers: [{ name: 'notes', description: { pt: 'Notas', en: 'Notes' }, builtIn: true }], canAdd: false });
    expect(text).not.toContain('secret');
  });
});

describe('the profile: about the person, rules for every bot, limits', () => {
  const make = async () => {
    const profile = await Profile.open({ file: join(root, `settings-${Math.random().toString(36).slice(2)}.json`) });
    return { profile, api: createApp({ harness, bus, registry, drivers: {}, mcpCatalog: {}, token: TOKEN, allowedOrigins: [], profile }) };
  };
  const put = (api: ReturnType<typeof createApp>, body: unknown, headers: Record<string, string> = auth) =>
    api.request('/profile', { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  test('GET /profile gives the defaults at first; PUT changes the fields given', async () => {
    const { api, profile } = await make();
    expect(await (await api.request('/profile', { headers: auth })).json()).toEqual({ profile: { name: '', about: '', rules: '', approvalMinutes: 5, toolMinutes: 1, scheduledRunsPerDay: 48 } });
    const res = await put(api, { name: 'Ana', rules: 'Be kind.' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ profile: { name: 'Ana', about: '', rules: 'Be kind.', approvalMinutes: 5, toolMinutes: 1, scheduledRunsPerDay: 48 } });
    expect(profile.get().name).toBe('Ana');
  });

  test('a value that is refused names its field, and nothing changes', async () => {
    const { api, profile } = await make();
    const res = await put(api, { name: 'Ana', approvalMinutes: 0 });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_profile', field: 'approvalMinutes' });
    expect(profile.get().name).toBe('');
  });

  test('a body that is not JSON is refused', async () => {
    const { api } = await make();
    const res = await api.request('/profile', { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{oops' });
    expect(res.status).toBe(400);
  });

  test('both need the window token; without a profile there is no route', async () => {
    const { api } = await make();
    expect((await api.request('/profile')).status).toBe(401);
    expect((await put(api, { name: 'x' }, {})).status).toBe(401);
    expect((await app.request('/profile', { headers: auth })).status).toBe(404);
    expect((await put(app, { name: 'x' })).status).toBe(404);
  });
});

describe('about', () => {
  test('GET /about says the version, to the window only', async () => {
    const api = createApp({ harness, bus, registry, drivers: {}, mcpCatalog: {}, token: TOKEN, allowedOrigins: [], version: '1.2.3' });
    expect(await (await api.request('/about', { headers: auth })).json()).toEqual({ version: '1.2.3' });
    expect((await api.request('/about')).status).toBe(401);
  });

  test('a core that was not told its version says null, not a made-up one', async () => {
    expect(await (await app.request('/about', { headers: auth })).json()).toEqual({ version: null });
  });
});

describe('export and import', () => {
  const file = { format: 'trama-export', version: 1, exportedAt: '2026-12-12T15:00:00.000Z', bots: [], connectors: [] };
  const make = () => {
    const imported: unknown[] = [];
    const transfer = {
      export: () => file as never,
      preview: (given: unknown) => ({ bots: [], connectors: [], seen: given }) as never,
      importBots: async (given: unknown) => {
        imported.push(given);
        return { created: [], existing: [], notCreated: [], refused: [], changed: [] };
      },
    };
    return { imported, api: createApp({ harness, bus, registry, drivers: {}, mcpCatalog: {}, token: TOKEN, allowedOrigins: [], transfer }) };
  };
  const post = (api: ReturnType<typeof make>['api'], path: string, body: string, headers: Record<string, string> = auth) => api.request(path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body });

  test('GET /export gives the file', async () => {
    const { api } = make();
    expect(await (await api.request('/export', { headers: auth })).json()).toEqual(file);
  });

  test('POST /import/preview reads the file and changes nothing', async () => {
    const { api, imported } = make();
    const res = await post(api, '/import/preview', JSON.stringify(file));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ bots: [], connectors: [], seen: file });
    expect(imported).toEqual([]);
  });

  test('POST /import/bots imports the file it was given', async () => {
    const { api, imported } = make();
    const res = await post(api, '/import/bots', JSON.stringify(file));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ created: [], existing: [], notCreated: [], refused: [], changed: [] });
    expect(imported).toEqual([file]);
  });

  test.each([['text that is not JSON', '{oops'], ['another format', JSON.stringify({ ...file, format: 'x' })], ['an extra field', JSON.stringify({ ...file, extra: 1 })], ['a file that is too large', JSON.stringify({ ...file, pad: 'x'.repeat(2_000_001) })]])('%s is refused on both routes and nothing is imported', async (_label, body) => {
    const { api, imported } = make();
    for (const path of ['/import/preview', '/import/bots']) {
      const res = await post(api, path, body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_import' });
    }
    expect(imported).toEqual([]);
  });

  test('all three need the window token; without the dependency there is no route', async () => {
    const { api, imported } = make();
    expect((await api.request('/export')).status).toBe(401);
    expect((await post(api, '/import/preview', JSON.stringify(file), {})).status).toBe(401);
    expect((await post(api, '/import/bots', JSON.stringify(file), {})).status).toBe(401);
    expect(imported).toEqual([]);
    expect((await app.request('/export', { headers: auth })).status).toBe(404);
    expect((await app.request('/import/bots', { method: 'POST', headers: auth, body: '{}' })).status).toBe(404);
  });
});

describe('spending', () => {
  const row = { turns: 1, inputTokens: 10, outputTokens: 5, weightedTokens: 0.015, unmeasured: 0 };
  const make = () => {
    const asked: (Date | null)[] = [];
    const spending = async (since: Date | null) => {
      asked.push(since);
      return { total: row, byBot: [{ botId: 'biscoito', ...row }], byModel: [{ model: 'claude/haiku', ...row }] };
    };
    const now = () => new Date('2026-12-12T15:00:00.000Z');
    return { asked, api: createApp({ harness, bus, registry, drivers: {}, mcpCatalog: {}, token: TOKEN, allowedOrigins: [], spending, now }) };
  };

  test('GET /spending sums everything when no period is given', async () => {
    const { api, asked } = make();
    const res = await api.request('/spending', { headers: auth });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ days: null, since: null, total: row, byBot: [{ botId: 'biscoito', ...row }], byModel: [{ model: 'claude/haiku', ...row }] });
    expect(asked).toEqual([null]);
  });

  test.each([['7', '2026-12-05T15:00:00.000Z'], ['30', '2026-11-12T15:00:00.000Z']])('days=%s starts that many days before now', async (days, since) => {
    const { api, asked } = make();
    const body = (await (await api.request(`/spending?days=${days}`, { headers: auth })).json()) as { days: number; since: string };
    expect(body.days).toBe(Number(days));
    expect(body.since).toBe(since);
    expect(asked[0]?.toISOString()).toBe(since);
  });

  test.each([['0'], ['8'], ['-7'], ['7.5'], ['abc'], ['']])('days=%j is refused', async (days) => {
    const { api, asked } = make();
    const res = await api.request(`/spending?days=${days}`, { headers: auth });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_period' });
    expect(asked).toEqual([]);
  });

  test('it needs the window token; without the dependency there is no route', async () => {
    const { api } = make();
    expect((await api.request('/spending')).status).toBe(401);
    expect((await app.request('/spending', { headers: auth })).status).toBe(404);
  });
});

describe('the data on disk', () => {
  const make = () => {
    const removed: string[] = [];
    const data = {
      summary: async () => ({ home: '/home/me/.trama', threads: { count: 3, bytes: 300 }, orphans: { count: 1, bytes: 100, ids: ['dm-gone'] } }),
      removeOrphans: async () => {
        removed.push('dm-gone');
        return { removed: ['dm-gone'], bytes: 100 };
      },
    };
    return { removed, api: createApp({ harness, bus, registry, drivers: {}, mcpCatalog: {}, token: TOKEN, allowedOrigins: [], data, modelsFile: '/home/me/.trama/models.yaml' }) };
  };

  test('GET /data says where the data is, how much there is and what has no owner', async () => {
    const { api } = make();
    expect(await (await api.request('/data', { headers: auth })).json()).toEqual({
      home: '/home/me/.trama',
      modelsFile: '/home/me/.trama/models.yaml',
      threads: { count: 3, bytes: 300 },
      orphans: { count: 1, bytes: 100, ids: ['dm-gone'] },
    });
  });

  test('DELETE /data/orphans deletes them and says what went', async () => {
    const { api, removed } = make();
    const res = await api.request('/data/orphans', { method: 'DELETE', headers: auth });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ removed: ['dm-gone'], bytes: 100 });
    expect(removed).toEqual(['dm-gone']);
  });

  test('both need the window token; without the dependency there is no route', async () => {
    const { api, removed } = make();
    expect((await api.request('/data')).status).toBe(401);
    expect((await api.request('/data/orphans', { method: 'DELETE' })).status).toBe(401);
    expect(removed).toEqual([]);
    expect((await app.request('/data', { headers: auth })).status).toBe(404);
    expect((await app.request('/data/orphans', { method: 'DELETE', headers: auth })).status).toBe(404);
  });
});

describe('review fixes: races and missing engines', () => {
  test('a delete racing a message that is being accepted is refused', async () => {
    // The message is accepted but its turn is not registered yet: not awaited on purpose.
    const sending = harness.sendMessage({ threadId: 'dm-a', botId: 'a', text: 'hi' });
    const deleted = await app.request('/bots/a', { method: 'DELETE', headers: auth });
    await sending;
    expect(deleted.status).toBe(409);
    expect(await deleted.json()).toEqual({ error: 'bot_busy' });
    expect(registry.get('a')).not.toBeNull();
  });

  test('a message to a bot whose engine is gone → 409 engine_unavailable, not unknown_bot', async () => {
    await build(0, [{ id: 'old', name: 'Old', instructions: '', model: 'gone/model', mcpServers: [], internalTools: [], sensitiveTools: [], allowedEngines: [] }]);
    const res = await post('/threads/dm-old/messages', { botId: 'old', text: 'hi' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'engine_unavailable' });
  });
});

describe('approvals', () => {
  const never = new AbortController().signal;
  const decide = (path: string, body: unknown, headers?: Record<string, string>) => post(`/threads/${path}`, body, headers);

  beforeEach(() => build());

  test('approve and deny settle the waiting call with 204', async () => {
    const first = approvals.wait({ threadId: 'dm-a', toolId: 'u1' }, never);
    const second = approvals.wait({ threadId: 'dm-a', toolId: 'u2' }, never);
    const res = await decide('dm-a/approvals/u1', { decision: 'approve' });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect((await decide('dm-a/approvals/u2', { decision: 'deny' })).status).toBe(204);
    expect([await first, await second]).toEqual(['approved', 'denied']);
  });

  test('a call that does not exist, belongs to another thread or was already decided → 404', async () => {
    const wait = approvals.wait({ threadId: 'dm-a', toolId: 'u1' }, never);
    for (const path of ['dm-a/approvals/nope', 'dm-b/approvals/u1']) {
      const res = await decide(path, { decision: 'approve' });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'approval_not_found' });
    }
    expect(approvals.pending('dm-a')).toEqual(['u1']);
    expect((await decide('dm-a/approvals/u1', { decision: 'deny' })).status).toBe(204);
    expect((await decide('dm-a/approvals/u1', { decision: 'approve' })).status).toBe(404);
    expect(await wait).toBe('denied');
  });

  test.each([[{ decision: 'yes' }], [{}], [{ decision: 'approve', always: true }], ['approve'], ['{not json']])('body %j → 400 and nothing is decided', async (body) => {
    void approvals.wait({ threadId: 'dm-a', toolId: 'u1' }, never);
    const res = await decide('dm-a/approvals/u1', body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_body' });
    expect(approvals.pending('dm-a')).toEqual(['u1']);
  });

  test('only the window decides: no token, a wrong token or a turn token → 401', async () => {
    void approvals.wait({ threadId: 'dm-a', toolId: 'u1' }, never);
    const turnToken = tokens.issue({ threadId: 'dm-a', turnId: 't1', botId: 'a', rootTurnId: 't1', depth: 0, signal: never });
    const attempts: Record<string, string>[] = [{}, { Authorization: 'Bearer nope' }, { Authorization: `Bearer ${turnToken}` }];
    for (const headers of attempts) {
      expect((await decide('dm-a/approvals/u1', { decision: 'approve' }, headers)).status).toBe(401);
    }
    expect(approvals.pending('dm-a')).toEqual(['u1']);
  });
});

describe('tools of a connector', () => {
  beforeEach(() => build());

  test('names and descriptions only', async () => {
    const res = await app.request('/mcp-servers/notes/tools', { headers: auth });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({ tools: [{ name: 'read_note', description: 'Reads a note' }] });
    expect(body).not.toContain('secret');
  });

  test('a tool the catalog says always asks is marked, so the window can show it', async () => {
    connectorTools = async () => [{ name: 'read_note', description: 'Reads a note', inputSchema: {} }, { name: 'delete_note', description: 'Deletes', inputSchema: {} }] as never;
    notesEntry.alwaysAsk = ['delete_note'];
    try {
      const res = await app.request('/mcp-servers/notes/tools', { headers: auth });
      expect(await res.json()).toEqual({ tools: [{ name: 'read_note', description: 'Reads a note' }, { name: 'delete_note', description: 'Deletes', alwaysAsks: true }] });
    } finally {
      delete notesEntry.alwaysAsk;
    }
  });

  test.each(['vanished', 'constructor', '__proto__'])('a server that is not in the catalog (%s) → 404 and nothing is started', async (name) => {
    let asked = false;
    connectorTools = async () => {
      asked = true;
      return [];
    };
    const res = await app.request(`/mcp-servers/${name}/tools`, { headers: auth });
    expect(res.status).toBe(404);
    expect(asked).toBe(false);
  });

  test('a connector that cannot be loaded → 502 with a code, never the raw error', async () => {
    connectorTools = async () => {
      throw new Error('spawn /secret/bin/node ENOENT');
    };
    const res = await app.request('/mcp-servers/notes/tools', { headers: auth });
    expect(res.status).toBe(502);
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({ error: 'connector_unavailable' });
    expect(body).not.toContain('secret');
  });

  test('needs the window token', async () => {
    expect((await app.request('/mcp-servers/notes/tools')).status).toBe(401);
  });
});

describe('sensitive tools of a bot', () => {
  const body = { name: 'Careful', instructions: '', model: 'fake/fast', mcpServers: ['notes'] };

  beforeEach(() => build());

  test('are saved with the bot', async () => {
    const created = await post('/bots', { ...body, sensitiveTools: ['notes__read_note'], allowedEngines: [] });
    expect(created.status).toBe(201);
    expect(((await created.json()) as { bot: BotConfig }).bot.sensitiveTools).toEqual(['notes__read_note']);
  });

  test.each([[['other__x']], [['delegate']], [[1]], ['notes']])('sensitiveTools %j → 400', async (sensitiveTools) => {
    const res = await post('/bots', { ...body, sensitiveTools });
    expect(res.status).toBe(400);
  });

  test('a mark on something the bot does not have names the field', async () => {
    const res = await post('/bots', { ...body, sensitiveTools: ['other__x'], allowedEngines: [] });
    expect(await res.json()).toEqual({ error: 'invalid_bot', field: 'sensitiveTools' });
  });
});

describe('the model table and bots in auto', () => {
  const auto = { name: 'Chooser', instructions: '', model: 'auto', mcpServers: [] };

  test('GET /models serves the table, behind the window token', async () => {
    const res = await app.request('/models', { headers: auth });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(MODEL_TABLE);
    expect((await app.request('/models')).status).toBe(401);
  });

  test('a bot is created and edited in auto, with the engines it may use', async () => {
    const created = await post('/bots', { ...auto, allowedEngines: ['fake'] });
    expect(created.status).toBe(201);
    expect(((await created.json()) as { bot: BotConfig }).bot).toMatchObject({ model: 'auto', allowedEngines: ['fake'] });
    const edited = await send('PUT', '/bots/chooser', auto);
    expect(((await edited.json()) as { bot: BotConfig }).bot).toMatchObject({ model: 'auto', allowedEngines: [] });
  });

  test.each([
    ['an engine that does not exist', ['nope']],
    ['something that is not a list', 'fake'],
  ])('%s as allowed engine → 400 invalid_bot', async (_name, allowedEngines) => {
    const res = await post('/bots', { ...auto, allowedEngines });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: allowedEngines === 'fake' ? 'invalid_body' : 'invalid_bot' });
  });

  test('an easy message and a hard one to a bot in auto are answered by different models, and the history says which', async () => {
    await post('/bots', auto);
    const ask = async (text: string) => {
      expect((await post('/threads/dm-chooser/messages', { botId: 'chooser', text })).status).toBe(202);
      await harness.idle();
    };
    await ask('oi');
    await ask('Planeje a arquitetura do serviço, passo a passo');
    const { events } = (await (await app.request('/threads/dm-chooser/events', { headers: auth })).json()) as { events: CanonicalEvent[] };
    const routes = events.filter((e) => e.type === 'route.decided').map((e) => (e.data as { chosen: string }).chosen);
    expect(routes).toEqual(['fake/fast', 'fake/careful']);
    expect(events.filter((e) => e.type === 'turn.started').map((e) => e.data)).toEqual([
      { engine: 'auto', model: 'auto' },
      { engine: 'auto', model: 'auto' },
    ]);
    expect(events.filter((e) => e.type === 'turn.completed')).toHaveLength(2);
  });
});

describe('the example team', () => {
  type Answer = { created: BotConfig[]; existing: string[]; notCreated: string[] };

  test('POST /example-team creates the three bots, behind the window token', async () => {
    expect((await app.request('/example-team', { method: 'POST' })).status).toBe(401);
    const res = await post('/example-team', {});
    expect(res.status).toBe(201);
    const answer = (await res.json()) as Answer;
    expect(answer.created.map((bot) => bot.id).sort()).toEqual(['coletor', 'pauteiro', 'redator']);
    expect(answer).toMatchObject({ existing: [], notCreated: [] });
    const listed = ((await (await app.request('/bots', { headers: auth })).json()) as { bots: BotConfig[] }).bots;
    expect(listed.map((bot) => bot.id)).toEqual(expect.arrayContaining(['pauteiro', 'coletor', 'redator']));
  });

  test('a second call creates nothing and says the three were already there', async () => {
    await post('/example-team', {});
    const res = await post('/example-team', {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ created: [], existing: ['Pauteiro', 'Coletor', 'Redator'], notCreated: [] });
  });

  test('two calls at once do not create the team twice', async () => {
    const answers = await Promise.all([post('/example-team', {}), post('/example-team', {})]);
    expect(answers.map((res) => res.status).sort()).toEqual([200, 201]);
    expect(registry.list().filter((bot) => bot.name === 'Coletor')).toHaveLength(1);
  });

  test('at the bot limit it creates what fits and says what was left out', async () => {
    for (let i = registry.list().length; i < MAX_BOTS - 1; i += 1) {
      await registry.create({ name: `Filler ${i}`, instructions: '', model: 'fake/fast', mcpServers: [] });
    }
    const res = await post('/example-team', {});
    expect(res.status).toBe(201);
    const answer = (await res.json()) as Answer;
    expect(answer.created.map((bot) => bot.name)).toEqual(['Coletor']);
    expect(answer.notCreated).toEqual(['Pauteiro', 'Redator']);
  });

  test('a bot of the team answers like any other bot in auto', async () => {
    await post('/example-team', {});
    expect((await post('/threads/dm-redator/messages', { botId: 'redator', text: 'hi' })).status).toBe(202);
    await harness.idle();
    const { events } = (await (await app.request('/threads/dm-redator/events', { headers: auth })).json()) as { events: CanonicalEvent[] };
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['route.decided', 'turn.completed']));
  });
});

describe('threads with several bots', () => {
  const room = { title: 'Sala', botIds: ['a', 'b'], defaultBotId: 'a' };
  const json = async (res: Response) => ({ status: res.status, body: await res.json() });
  const list = async () => ((await (await app.request('/threads', { headers: auth })).json()) as { threads: unknown[] }).threads;
  const finished = async (threadId: string) => {
    await harness.idle();
    return harness.history(threadId);
  };
  /** Reads the raw SSE text until it contains `needle`. */
  async function rawUntil(res: Response, needle: string) {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let raw = '';
    while (!raw.includes(needle)) {
      const { value, done } = await reader.read();
      if (done) break;
      raw += decoder.decode(value, { stream: true });
    }
    await reader.cancel();
    return raw;
  }

  test('create, list, edit and delete', async () => {
    expect(await list()).toEqual([]);
    const created = await json(await post('/threads', room));
    expect(created).toEqual({ status: 201, body: { thread: { id: 'g-sala', ...room } } });
    expect(await list()).toEqual([{ id: 'g-sala', ...room }]);

    const edited = await json(await send('PUT', '/threads/g-sala', { title: 'Sala 2', botIds: ['b'], defaultBotId: 'b' }));
    expect(edited).toEqual({ status: 200, body: { thread: { id: 'g-sala', title: 'Sala 2', botIds: ['b'], defaultBotId: 'b' } } });

    expect(await json(await send('DELETE', '/threads/g-sala'))).toEqual({ status: 200, body: { deleted: true } });
    expect(await list()).toEqual([]);
  });

  test.each([
    ['title', { ...room, title: '  ' }],
    ['botIds', { ...room, botIds: ['a', 'ghost'] }],
    ['botIds', { ...room, botIds: [] }],
    ['defaultBotId', { ...room, defaultBotId: 'ghost' }],
  ])('a bad %s → 400 invalid_thread naming the field, on create and on edit', async (field, body) => {
    expect(await json(await post('/threads', body))).toEqual({ status: 400, body: { error: 'invalid_thread', field } });
    await post('/threads', room);
    expect(await json(await send('PUT', '/threads/g-sala', body))).toEqual({ status: 400, body: { error: 'invalid_thread', field } });
    expect(await list()).toEqual([{ id: 'g-sala', ...room }]);
  });

  test.each([[{}], [{ ...room, id: 'g-mine' }], [{ ...room, botIds: 'a' }], ['not json']])('body %j → 400 invalid_body', async (body) => {
    expect(await json(await post('/threads', body))).toEqual({ status: 400, body: { error: 'invalid_body' } });
    expect(await list()).toEqual([]);
  });

  test('a second thread with the same title is refused; an unknown thread is 404', async () => {
    await post('/threads', room);
    expect(await json(await post('/threads', { ...room, title: 'sala' }))).toEqual({ status: 400, body: { error: 'invalid_thread', field: 'title' } });
    for (const res of [await send('PUT', '/threads/g-ghost', room), await send('DELETE', '/threads/g-ghost')]) {
      expect(await json(res)).toEqual({ status: 404, body: { error: 'unknown_thread' } });
    }
  });

  test('there is a limit to how many threads exist', async () => {
    for (let i = 0; i < MAX_THREADS; i += 1) expect((await post('/threads', { ...room, title: `Sala ${i}` })).status).toBe(201);
    expect(await json(await post('/threads', { ...room, title: 'One more' }))).toEqual({ status: 409, body: { error: 'thread_limit' } });
  });

  test.each([
    ['GET', '/threads'],
    ['POST', '/threads'],
    ['PUT', '/threads/g-sala'],
    ['DELETE', '/threads/g-sala'],
  ])('%s %s without the window token → 401', async (method, path) => {
    await post('/threads', room);
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, ...(method === 'GET' || method === 'DELETE' ? {} : { body: JSON.stringify(room) }) });
    expect(res.status).toBe(401);
    expect(await list()).toEqual([{ id: 'g-sala', ...room }]);
  });

  test('a message goes to the bot named at its start, or to the default; the answer says who got it', async () => {
    await post('/threads', room);
    const first = await json(await post('/threads/g-sala/messages', { text: 'hello' }));
    expect(first).toMatchObject({ status: 202, body: { botId: 'a' } });
    await harness.idle();
    const second = await json(await post('/threads/g-sala/messages', { text: '@Bot B hello' }));
    expect(second).toMatchObject({ status: 202, body: { botId: 'b' } });
    const events = await finished('g-sala');
    expect(events.filter((e) => e.type === 'user.message').map((e) => e.data)).toEqual([
      { text: 'hello', to: 'a' },
      { text: '@Bot B hello', to: 'b' },
    ]);
    expect(events.filter((e) => e.type === 'turn.started').map((e) => [e.turnId, e.botId])).toEqual([
      [first.body.turnId, 'a'],
      [second.body.turnId, 'b'],
    ]);
  });

  test.each([
    [{ text: '@ghost hello' }, 400, 'unknown_addressee'],
    [{ text: '@Bot B' }, 400, 'empty_message'],
    [{ text: 'hello', botId: 'ghost' }, 400, 'bot_not_in_thread'],
  ])('message %j → %i %s, and nothing is recorded', async (body, status, error) => {
    await post('/threads', room);
    expect(await json(await post('/threads/g-sala/messages', body))).toEqual({ status, body: { error } });
    expect(await finished('g-sala')).toEqual([]);
  });

  test('a message to a thread that was deleted, or never existed → 404; its events stay readable', async () => {
    await post('/threads', room);
    await post('/threads/g-sala/messages', { text: 'hello' });
    const before = await finished('g-sala');
    await send('DELETE', '/threads/g-sala');
    expect(await json(await post('/threads/g-sala/messages', { text: 'hello' }))).toEqual({ status: 404, body: { error: 'unknown_thread' } });
    expect(await json(await post('/threads/g-never/messages', { text: 'hello', botId: 'a' }))).toEqual({ status: 404, body: { error: 'unknown_thread' } });
    expect(((await (await app.request('/threads/g-sala/events', { headers: auth })).json()) as { events: unknown[] }).events).toEqual(before);
    // A new thread with the same title does not open showing the old one.
    expect((await json(await post('/threads', room))).body.thread.id).toBe('g-sala-2');
  });

  test('a conversation with one bot still needs the bot in the body', async () => {
    expect(await json(await post('/threads/dm-a/messages', { text: 'hello' }))).toEqual({ status: 400, body: { error: 'invalid_body' } });
  });

  test('while a turn runs in a thread it cannot be edited or deleted', async () => {
    await build(20);
    await post('/threads', room);
    const { turnId } = (await (await post('/threads/g-sala/messages', { text: 'long story' })).json()) as { turnId: string };
    expect(await json(await send('PUT', '/threads/g-sala', { ...room, botIds: ['a'] }))).toEqual({ status: 409, body: { error: 'turn_active' } });
    expect(await json(await send('DELETE', '/threads/g-sala'))).toEqual({ status: 409, body: { error: 'turn_active' } });
    expect(await list()).toEqual([{ id: 'g-sala', ...room }]);
    await post(`/turns/${turnId}/cancel`, {});
    await harness.idle();
    expect((await send('DELETE', '/threads/g-sala')).status).toBe(200);
  });

  test('deleting a bot takes it out of every thread; a thread left with nobody takes no message', async () => {
    await post('/threads', room);
    await post('/threads', { title: 'Solo', botIds: ['a'], defaultBotId: 'a' });
    expect((await send('DELETE', '/bots/a')).status).toBe(200);
    expect(await list()).toEqual([
      { id: 'g-sala', title: 'Sala', botIds: ['b'], defaultBotId: 'b' },
      { id: 'g-solo', title: 'Solo', botIds: [], defaultBotId: null },
    ]);
    expect(await json(await post('/threads/g-solo/messages', { text: 'hello' }))).toEqual({ status: 409, body: { error: 'thread_has_no_bots' } });
    expect((await post('/threads/g-sala/messages', { text: 'hello' })).status).toBe(202);
  });

  test('every change to the threads is announced on the event stream, outside the event log', async () => {
    const changes: (() => unknown)[] = [
      () => post('/threads', room),
      () => send('PUT', '/threads/g-sala', { ...room, title: 'Sala 2' }),
      () => send('DELETE', '/bots/b'),
      () => send('DELETE', '/threads/g-sala'),
    ];
    for (const change of changes) {
      const res = await app.request('/events', { headers: auth });
      const reading = rawUntil(res, 'threads.changed');
      await change();
      expect(await reading).toContain('event: threads.changed\ndata: {}\n\n');
    }
  });

  test('a failed change and a bot deleted from no thread announce nothing', async () => {
    await post('/threads', { title: 'Solo', botIds: ['a'], defaultBotId: 'a' });
    const res = await app.request('/events', { headers: auth });
    const reading = readSse(res, (events) => events.some((e) => e.type === 'turn.completed'));
    await post('/threads', { ...room, title: '' });
    await send('DELETE', '/bots/b');
    await post('/threads/dm-a/messages', { botId: 'a', text: 'hello' });
    expect((await reading).raw).not.toContain('threads.changed');
  });
});

describe('the avatar of a bot', () => {
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'trama-api-avatar-'));
    await build();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const body = { name: 'Starry', instructions: '', model: 'fake/fast', mcpServers: [] };

  test('a bot is created and edited with an avatar', async () => {
    const created = await post('/bots', { ...body, avatar: 'comet' });
    expect(created.status).toBe(201);
    expect((await created.json()).bot.avatar).toBe('comet');
    const edited = await send('PUT', '/bots/starry', { ...body, avatar: 'ice' });
    expect((await edited.json()).bot.avatar).toBe('ice');
  });

  test('an avatar that does not exist is refused and names the field', async () => {
    const res = await post('/bots', { ...body, avatar: 'nebula' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'invalid_bot', field: 'avatar' });
    expect(registry.get('starry')).toBeNull();
  });
});
