import { describe, expect, test, vi } from 'vitest';
import { ApiError, createApi, parseSseChunk } from '../../web/src/api.ts';

const cfg = { apiBase: 'http://127.0.0.1:9999', token: 'secret' };

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('parseSseChunk', () => {
  test('splits complete events and returns the rest', () => {
    expect(parseSseChunk('data: {"a":1}\n\ndata: {"b"')).toEqual({ events: [{ a: 1 }], rest: 'data: {"b"' });
  });

  test('several events in one chunk come out in order', () => {
    expect(parseSseChunk('data: {"a":1}\n\ndata: {"a":2}\n\n')).toEqual({ events: [{ a: 1 }, { a: 2 }], rest: '' });
  });

  test('ignores ping comments and blank frames', () => {
    expect(parseSseChunk(': connected\n\n: ping\n\n\n\ndata: {"a":1}\n\n')).toEqual({ events: [{ a: 1 }], rest: '' });
  });

  test('ignores data that is not JSON', () => {
    expect(parseSseChunk('data: not json\n\ndata: {"a":1}\n\n')).toEqual({ events: [{ a: 1 }], rest: '' });
  });

  test('an empty buffer yields nothing', () => {
    expect(parseSseChunk('')).toEqual({ events: [], rest: '' });
  });

  test('feeding the rest back with the next chunk completes the event', () => {
    const first = parseSseChunk('data: {"text":"he');
    const second = parseSseChunk(first.rest + 'llo"}\n\n');
    expect(second).toEqual({ events: [{ text: 'hello' }], rest: '' });
  });
});

describe('createApi', () => {
  test('send posts JSON with the bearer token', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(202, { turnId: 't1' }));
    const api = createApi(cfg, fetchMock as unknown as typeof fetch);

    expect(await api.send('dm-a', 'a', 'hello')).toEqual({ turnId: 't1' });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:9999/threads/dm-a/messages');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer secret');
    expect(JSON.parse(init.body as string)).toEqual({ botId: 'a', text: 'hello' });
  });

  test('send with 409 rejects with the error code from the core', async () => {
    const api = createApi(cfg, (async () => jsonResponse(409, { error: 'turn_active' })) as typeof fetch);
    const error = await api.send('dm-a', 'a', 'hello').catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'turn_active', status: 409 });
  });

  test('a network failure rejects with code network', async () => {
    const api = createApi(cfg, (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch);
    await expect(api.listBots()).rejects.toMatchObject({ code: 'network' });
  });

  test('an error response that is not JSON rejects with code internal', async () => {
    const api = createApi(cfg, (async () => new Response('<html>', { status: 500 })) as typeof fetch);
    await expect(api.listBots()).rejects.toMatchObject({ code: 'internal', status: 500 });
  });

  test('history encodes the thread id in the path', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, { events: [] }));
    const api = createApi(cfg, fetchMock as unknown as typeof fetch);
    await api.history('dm-a');
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('http://127.0.0.1:9999/threads/dm-a/events');
  });

  test('decideApproval posts the decision and accepts an empty 204', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    const api = createApi(cfg, fetchMock as unknown as typeof fetch);
    await expect(api.decideApproval('dm-a', 'tool/1', 'approve')).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:9999/threads/dm-a/approvals/tool%2F1');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ decision: 'approve' });
  });

  test('decideApproval on a call that is no longer waiting throws the code', async () => {
    const api = createApi(cfg, (async () => jsonResponse(404, { error: 'approval_not_found' })) as typeof fetch);
    await expect(api.decideApproval('dm-a', 'u1', 'deny')).rejects.toMatchObject({ code: 'approval_not_found', status: 404 });
  });

  test('listConnectorTools returns the tools of one server', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, { tools: [{ name: 'read_note', description: 'Reads' }] }));
    const api = createApi(cfg, fetchMock as unknown as typeof fetch);
    expect(await api.listConnectorTools('notes')).toEqual([{ name: 'read_note', description: 'Reads' }]);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('http://127.0.0.1:9999/mcp-servers/notes/tools');
  });

  test('installExampleTeam asks the core for the team and returns what happened', async () => {
    const answer = { created: [], existing: ['Pauteiro'], notCreated: [], ids: { pauteiro: 'pauteiro' } };
    const fetchMock = vi.fn(async () => jsonResponse(200, answer));
    const api = createApi(cfg, fetchMock as unknown as typeof fetch);
    expect(await api.installExampleTeam()).toEqual(answer);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:9999/example-team');
    expect(init.method).toBe('POST');
  });

  test('listModels returns the model table', async () => {
    const table = { minScore: { low: 1, medium: 2, high: 3 }, models: [] };
    const fetchMock = vi.fn(async () => jsonResponse(200, table));
    const api = createApi(cfg, fetchMock as unknown as typeof fetch);
    expect(await api.listModels()).toEqual(table);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('http://127.0.0.1:9999/models');
  });

  test('cancel returns the cancelled flag', async () => {
    const api = createApi(cfg, (async () => jsonResponse(200, { cancelled: true })) as typeof fetch);
    expect(await api.cancel('t1')).toBe(true);
  });

  test('subscribe reports connected, delivers events, then reconnects when the stream ends', async () => {
    vi.useFakeTimers();
    const encoder = new TextEncoder();
    let calls = 0;
    const fetchMock = (async () => {
      calls += 1;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(': connected\n\n'));
          controller.enqueue(encoder.encode(`data: {"id":"e${calls}","type":"turn.completed"}\n\n`));
          controller.close();
        },
      });
      return new Response(body, { status: 200 });
    }) as typeof fetch;
    const events: unknown[] = [];
    const statuses: string[] = [];

    const stop = createApi(cfg, fetchMock).subscribe(
      (e) => events.push(e),
      (s) => statuses.push(s),
    );
    await vi.advanceTimersByTimeAsync(10);
    expect(statuses).toEqual(['connected', 'reconnecting']);
    expect(events).toEqual([{ id: 'e1', type: 'turn.completed' }]);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(2);
    expect(statuses.slice(0, 3)).toEqual(['connected', 'reconnecting', 'connected']);

    stop();
    const callsAfterStop = calls;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toBe(callsAfterStop);
    vi.useRealTimers();
  });

  test('subscribe keeps retrying, waiting longer each time, while the core is unreachable', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchMock = (async () => {
      calls += 1;
      throw new TypeError('fetch failed');
    }) as typeof fetch;

    const stop = createApi(cfg, fetchMock).subscribe(() => {}, () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(3);

    stop();
    vi.useRealTimers();
  });
});

describe('createApi: bots, engines and MCP servers', () => {
  const input = { name: 'Helper', instructions: 'help', model: 'fake/fast', mcpServers: ['notes'], internalTools: [], sensitiveTools: [], allowedEngines: [] };
  const bot = { id: 'helper', ...input };

  function recording(status: number, body: unknown) {
    const fetchMock = vi.fn(async () => jsonResponse(status, body));
    const api = createApi(cfg, fetchMock as unknown as typeof fetch);
    const call = () => fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    return { api, call };
  }

  test('createBot posts the bot and returns the one the core created', async () => {
    const { api, call } = recording(201, { bot });
    expect(await api.createBot(input)).toEqual(bot);
    const [url, init] = call();
    expect(url).toBe('http://127.0.0.1:9999/bots');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(input);
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer secret');
  });

  test('updateBot puts to the bot, with the id escaped', async () => {
    const { api, call } = recording(200, { bot });
    expect(await api.updateBot('a/b', input)).toEqual(bot);
    const [url, init] = call();
    expect(url).toBe('http://127.0.0.1:9999/bots/a%2Fb');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual(input);
  });

  test('deleteBot sends DELETE', async () => {
    const { api, call } = recording(200, { deleted: true });
    await api.deleteBot('helper');
    const [url, init] = call();
    expect(url).toBe('http://127.0.0.1:9999/bots/helper');
    expect(init.method).toBe('DELETE');
  });

  test('listEngines and listMcpServers return the lists', async () => {
    const engines = [{ id: 'fake', installed: true, loggedIn: true, models: ['fast'] }];
    const servers = [{ name: 'notes', description: { pt: 'Notas', en: 'Notes' } }];
    expect(await recording(200, { engines }).api.listEngines()).toEqual(engines);
    expect(await recording(200, { servers }).api.listMcpServers()).toEqual(servers);
  });

  test('an invalid bot rejects with the field the core pointed at', async () => {
    const { api } = recording(400, { error: 'invalid_bot', field: 'name' });
    const error = await api.createBot(input).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'invalid_bot', status: 400, field: 'name' });
  });

  test('other errors carry no field', async () => {
    const { api } = recording(409, { error: 'bot_busy' });
    expect(await api.deleteBot('a').catch((e) => e)).toMatchObject({ code: 'bot_busy', field: null });
  });
});

describe('createApi: conversations with several bots', () => {
  const room = { title: 'Sala', botIds: ['a', 'b'], defaultBotId: 'a' };
  const calls = (mock: ReturnType<typeof vi.fn>) =>
    (mock.mock.calls as unknown as [string, RequestInit][]).map(([url, init]) => [init.method ?? 'GET', url.replace(cfg.apiBase, ''), init.body ? JSON.parse(init.body as string) : null]);

  test('list, create, edit and delete', async () => {
    const thread = { id: 'g-sala', ...room };
    const fetchMock = vi.fn(async (_url: string, init: RequestInit = {}) =>
      init.method === 'DELETE' ? jsonResponse(200, { deleted: true }) : init.method ? jsonResponse(200, { thread }) : jsonResponse(200, { threads: [thread] }),
    );
    const api = createApi(cfg, fetchMock as unknown as typeof fetch);
    expect(await api.listThreads()).toEqual([thread]);
    expect(await api.createThread(room)).toEqual(thread);
    expect(await api.updateThread('g-sala', room)).toEqual(thread);
    await api.deleteThread('g-sala');
    expect(calls(fetchMock)).toEqual([
      ['GET', '/threads', null],
      ['POST', '/threads', room],
      ['PUT', '/threads/g-sala', room],
      ['DELETE', '/threads/g-sala', null],
    ]);
  });

  test('a refused field comes back with its name', async () => {
    const api = createApi(cfg, (async () => jsonResponse(400, { error: 'invalid_thread', field: 'botIds' })) as typeof fetch);
    expect(await api.createThread(room).catch((e) => e)).toMatchObject({ code: 'invalid_thread', field: 'botIds' });
  });

  test('a message with no bot leaves the bot out of the body; the answer says who got it', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(202, { turnId: 't1', botId: 'b' }));
    const api = createApi(cfg, fetchMock as unknown as typeof fetch);
    expect(await api.send('g-sala', null, '@Bot B hi')).toEqual({ turnId: 't1', botId: 'b' });
    expect(calls(fetchMock)).toEqual([['POST', '/threads/g-sala/messages', { text: '@Bot B hi' }]]);
  });

  test('a named frame of the stream is a notice, not an event', async () => {
    expect(parseSseChunk('event: threads.changed\ndata: {}\n\ndata: {"a":1}\n\n')).toEqual({ events: [{ notice: 'threads.changed' }, { a: 1 }], rest: '' });

    const encoder = new TextEncoder();
    let opened = 0;
    const fetchMock = (async (_url: string, init: RequestInit) => {
      opened += 1;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(': connected\n\nevent: threads.changed\ndata: {}\n\ndata: {"id":"e1","type":"turn.completed"}\n\n'));
            init.signal!.addEventListener('abort', () => controller.close());
          },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const events: unknown[] = [];
    const notices: string[] = [];
    const stop = createApi(cfg, fetchMock).subscribe((e) => events.push(e), () => {}, (name) => notices.push(name));
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(notices).toEqual(['threads.changed']);
    expect(opened).toBe(1);
    stop();
  });

  test('a named frame passes on its data when it has some', () => {
    expect(parseSseChunk('event: schedule.run\ndata: {"name":"Job","outcome":"done"}\n\nevent: schedules.changed\ndata: {}\n\n').events).toEqual([
      { notice: 'schedule.run', data: { name: 'Job', outcome: 'done' } },
      { notice: 'schedules.changed' },
    ]);
  });

  test('the schedule routes', async () => {
    const calls: [string, string, unknown][] = [];
    const fetchMock = (async (url: string, init: RequestInit = {}) => {
      calls.push([init.method ?? 'GET', url.replace(cfg.apiBase, ''), init.body === undefined ? undefined : JSON.parse(String(init.body))]);
      const path = url.replace(cfg.apiBase, '');
      const json = path === '/schedules' && (init.method ?? 'GET') === 'GET' ? { schedules: [], today: { started: 0, cap: 48 } } : path.endsWith('/run') ? { turnId: 't1' } : { schedule: { id: 's-1' }, deleted: true };
      return new Response(JSON.stringify(json), { status: 200 });
    }) as unknown as typeof fetch;
    const api = createApi(cfg, fetchMock);
    expect(await api.listSchedules()).toEqual({ schedules: [], today: { started: 0, cap: 48 } });
    const input = { name: 'J', botId: 'a', threadId: 'dm-a', prompt: 'p', when: { kind: 'once' as const, at: '2026-12-14T09:00:00Z' } };
    expect(await api.createSchedule(input)).toEqual({ id: 's-1' });
    expect(await api.updateSchedule('s-1', { enabled: false })).toEqual({ id: 's-1' });
    await api.deleteSchedule('s-1');
    expect(await api.runSchedule('s-1')).toEqual({ turnId: 't1' });
    expect(calls).toEqual([
      ['GET', '/schedules', undefined],
      ['POST', '/schedules', input],
      ['PUT', '/schedules/s-1', { enabled: false }],
      ['DELETE', '/schedules/s-1', undefined],
      ['POST', '/schedules/s-1/run', undefined],
    ]);
  });
});
