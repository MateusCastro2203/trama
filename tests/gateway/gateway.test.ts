import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { CanonicalEvent } from '../../src/core/events.ts';
import { Gateway, type ConnectorPool, type InternalToolHandler, type ToolOutcome, type ToolSpec } from '../../src/gateway/gateway.ts';
import { Approvals } from '../../src/gateway/approvals.ts';
import type { TurnGrant } from '../../src/gateway/tokens.ts';
import type { BotConfig, InternalTool } from '../../src/registry/registry.ts';

const spec = (name: string): ToolSpec => ({ name, description: `does ${name}`, inputSchema: { type: 'object', properties: {} } });
const grant = (botId = 'a'): TurnGrant => ({ threadId: 'dm-a', turnId: 't1', botId, rootTurnId: 't1', depth: 0, signal: new AbortController().signal });
const never = new AbortController().signal;

let bots: BotConfig[];
let events: CanonicalEvent[];
let serverTools: Record<string, ToolSpec[] | Error>;
let calls: { server: string; tool: string; args: unknown }[];
let callImpl: (server: string, tool: string, args: unknown, signal: AbortSignal) => Promise<ToolOutcome>;
let internalRuns: unknown[];
let listCalls: string[];
let recycled: string[];
let approvals: Approvals;

function build(options: { connectorTimeoutMs?: number; warmTimeoutMs?: number; emit?: (e: CanonicalEvent) => Promise<void>; alwaysAsk?: (server: string, tool: string) => boolean; inspect?: (server: string, tool: string, args: unknown) => Promise<import('../../src/gateway/shell-scripts.ts').Inspection> } = {}) {
  const connectors: ConnectorPool = {
    async listTools(server) {
      listCalls.push(server);
      const tools = serverTools[server];
      if (tools === undefined || tools instanceof Error) throw tools ?? new Error('no such server');
      return tools;
    },
    async callTool(server, tool, args, signal) {
      calls.push({ server, tool, args });
      return callImpl(server, tool, args, signal);
    },
    async recycle(server) {
      recycled.push(server);
    },
  };
  const handler = (name: InternalTool): InternalToolHandler => ({
    spec: async (g) => ({ ...spec(name), description: `${name} for ${g.botId}` }),
    async run(g, args) {
      internalRuns.push({ name, botId: g.botId, args });
      return { text: `${name} done`, isError: false };
    },
  });
  return new Gateway({
    bots: { list: () => bots, get: (id) => bots.find((b) => b.id === id) ?? null },
    connectors,
    internal: {
      delegate: handler('delegate'),
      read_thread: handler('read_thread'),
      post_to_thread: handler('post_to_thread'),
      schedule_task: handler('schedule_task'),
      list_schedules: handler('list_schedules'),
      cancel_schedule: handler('cancel_schedule'),
    },
    catalog: ['notes', 'files', 'broken'],
    emit: options.emit ?? (async (e) => void events.push(e)),
    approvals,
    connectorTimeoutMs: options.connectorTimeoutMs,
    warmTimeoutMs: options.warmTimeoutMs,
    alwaysAsk: options.alwaysAsk,
    inspect: options.inspect,
  });
}

const bot = (change: Partial<BotConfig> = {}): BotConfig => ({
  id: 'a',
  name: 'A',
  instructions: '',
  model: 'eng/m',
  mcpServers: ['notes'],
  internalTools: [], sensitiveTools: [], allowedEngines: [],
  ...change,
});

beforeEach(() => {
  bots = [bot()];
  events = [];
  calls = [];
  internalRuns = [];
  listCalls = [];
  recycled = [];
  approvals = new Approvals();
  serverTools = { notes: [spec('list_notes'), spec('read_note')], files: [spec('read')], broken: new Error('spawn ENOENT') };
  callImpl = async (_server, tool) => ({ text: `${tool} result`, isError: false });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('Gateway.listTools', () => {
  test('lists the tools of the bot servers, named server__tool, with description and schema passed through', async () => {
    const tools = await build().listTools(grant());
    expect(tools.map((t) => t.name)).toEqual(['notes__list_notes', 'notes__read_note']);
    expect(tools[0]).toEqual({ ...spec('list_notes'), name: 'notes__list_notes' });
    expect(events).toEqual([]);
  });

  test('a bot with two connectors gets the tools of both, plus its internal tools', async () => {
    bots = [bot({ mcpServers: ['notes', 'files'], internalTools: ['delegate'], sensitiveTools: [], allowedEngines: [] })];
    const tools = await build().listTools(grant());
    expect(tools.map((t) => t.name)).toEqual(['notes__list_notes', 'notes__read_note', 'files__read', 'delegate']);
    expect(tools.at(-1)!.description).toBe('delegate for a');
  });

  test('the bot is read again on every call: a connector added by an edit shows up next time', async () => {
    const gateway = build();
    bots = [bot({ mcpServers: [] })];
    expect(await gateway.listTools(grant())).toEqual([]);
    bots = [bot({ mcpServers: ['notes'] })];
    expect(await gateway.listTools(grant())).toHaveLength(2);
  });

  test('a server the bot names but the catalog no longer has is reported in the conversation, not dropped in silence', async () => {
    bots = [bot({ mcpServers: ['vanished', 'constructor', 'notes'] })];
    serverTools.vanished = [spec('x')];
    expect((await build().listTools(grant())).map((t) => t.name)).toEqual(['notes__list_notes', 'notes__read_note']);
    const requested = events.filter((e) => e.type === 'tool.requested').map((e) => e.type === 'tool.requested' && e.data.name);
    expect(requested).toEqual(['vanished · connect', 'constructor · connect']);
    expect(events.filter((e) => e.type === 'tool.result').map((e) => e.type === 'tool.result' && [e.data.ok, e.data.preview])).toEqual([
      [false, 'not in the catalog'],
      [false, 'not in the catalog'],
    ]);
  });

  test('listing marks the grant: the harness can tell the engine reached the gateway', async () => {
    const g = grant();
    expect(g.reached).toBeUndefined();
    await build().listTools(g);
    expect(g.reached).toBe(true);
  });

  test('a connector that fails to load is left out, the others stay, and the failure is recorded in the conversation', async () => {
    bots = [bot({ mcpServers: ['broken', 'notes'] })];
    const tools = await build().listTools(grant());

    expect(tools.map((t) => t.name)).toEqual(['notes__list_notes', 'notes__read_note']);
    expect(events.map((e) => e.type)).toEqual(['tool.requested', 'tool.result']);
    const [requested, result] = events as [CanonicalEvent, CanonicalEvent];
    expect(requested).toMatchObject({ threadId: 'dm-a', turnId: 't1', botId: 'a', data: { name: 'broken · connect' } });
    expect(result).toMatchObject({ turnId: 't1', data: { ok: false, preview: 'spawn ENOENT' } });
    expect(requested.type === 'tool.requested' && result.type === 'tool.result' && requested.data.toolId === result.data.toolId).toBe(true);
  });

  test('tools whose exposed name would be invalid or repeated are left out', async () => {
    serverTools.notes = [spec('ok'), spec('has space'), spec('x'.repeat(60)), spec('ok'), spec('')];
    expect((await build().listTools(grant())).map((t) => t.name)).toEqual(['notes__ok']);
  });

  test('an unknown bot sees nothing', async () => {
    expect(await build().listTools(grant('ghost'))).toEqual([]);
  });
});

describe('Gateway.callTool', () => {
  test('runs a connector tool and records the request and the result with the same toolId and the turn context', async () => {
    const outcome = await build().callTool(grant(), 'notes__read_note', { name: 'segunda.md' }, never);

    expect(outcome).toEqual({ text: 'read_note result', isError: false });
    expect(calls).toEqual([{ server: 'notes', tool: 'read_note', args: { name: 'segunda.md' } }]);
    expect(events).toHaveLength(2);
    const [requested, result] = events as [CanonicalEvent, CanonicalEvent];
    expect(requested).toMatchObject({
      type: 'tool.requested',
      threadId: 'dm-a',
      turnId: 't1',
      botId: 'a',
      data: { name: 'notes · read_note', input: '{"name":"segunda.md"}' },
    });
    expect(result).toMatchObject({ type: 'tool.result', turnId: 't1', data: { ok: true, preview: 'read_note result' } });
    expect(requested.type === 'tool.requested' && result.type === 'tool.result' && requested.data.toolId === result.data.toolId).toBe(true);
  });

  test('the request is recorded before the tool runs', async () => {
    callImpl = async () => {
      expect(events.map((e) => e.type)).toEqual(['tool.requested']);
      return { text: 'ok', isError: false };
    };
    await build().callTool(grant(), 'notes__read_note', {}, never);
    expect(events).toHaveLength(2);
  });

  test('runs an internal tool the bot has', async () => {
    bots = [bot({ internalTools: ['delegate'], sensitiveTools: [], allowedEngines: [] })];
    const outcome = await build().callTool(grant(), 'delegate', { bot: 'b', task: 'x' }, never);
    expect(outcome).toEqual({ text: 'delegate done', isError: false });
    expect(internalRuns).toEqual([{ name: 'delegate', botId: 'a', args: { bot: 'b', task: 'x' } }]);
    expect(events[0]).toMatchObject({ data: { name: 'delegate' } });
  });

  test.each([
    ['a server the bot does not have', 'files__read'],
    ['a server that left the catalog', 'vanished__x'],
    ['an internal tool the bot does not have', 'delegate'],
    ['a tool with no server part', 'read_note'],
    ['an empty tool part', 'notes__'],
    ['an inherited object key', 'constructor'],
    ['an empty name', ''],
  ])('%s is refused without running anything and without events', async (_name, tool) => {
    serverTools.vanished = [spec('x')];
    const outcome = await build().callTool(grant(), tool, {}, never);
    expect(outcome).toEqual({ text: 'unknown tool', isError: true });
    expect(calls).toEqual([]);
    expect(internalRuns).toEqual([]);
    expect(events).toEqual([]);
  });

  test('a bot deleted in the middle of its turn can no longer call anything', async () => {
    const gateway = build();
    bots = [];
    expect(await gateway.callTool(grant(), 'notes__read_note', {}, never)).toEqual({ text: 'unknown tool', isError: true });
  });

  test('a tool that reports an error is recorded as failed', async () => {
    callImpl = async () => ({ text: 'note not found', isError: true });
    expect(await build().callTool(grant(), 'notes__read_note', {}, never)).toEqual({ text: 'note not found', isError: true });
    expect(events[1]).toMatchObject({ data: { ok: false, preview: 'note not found' } });
  });

  test('a connector that throws becomes an error result, never an exception', async () => {
    callImpl = async () => {
      throw new Error('server died');
    };
    expect(await build().callTool(grant(), 'notes__read_note', {}, never)).toEqual({ text: 'server died', isError: true });
    expect(events[1]).toMatchObject({ data: { ok: false, preview: 'server died' } });
  });

  test('a connector that never answers is given up on after the time limit', async () => {
    let aborted = false;
    callImpl = (_s, _t, _a, signal) =>
      new Promise(() => {
        signal.addEventListener('abort', () => (aborted = true));
      });
    const outcome = await build({ connectorTimeoutMs: 20 }).callTool(grant(), 'notes__read_note', {}, never);
    expect(outcome).toEqual({ text: 'the tool did not answer in time', isError: true });
    expect(aborted).toBe(true);
    expect(events[1]).toMatchObject({ data: { ok: false } });
    // A server that stopped answering is thrown away, so the next call starts a fresh one.
    expect(recycled).toEqual(['notes']);
  });

  test('aborting the call from outside ends it as an error and tells the connector', async () => {
    const controller = new AbortController();
    let aborted = false;
    callImpl = (_s, _t, _a, signal) =>
      new Promise(() => {
        signal.addEventListener('abort', () => (aborted = true));
      });
    const pending = build().callTool(grant(), 'notes__read_note', {}, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    expect(await pending).toEqual({ text: 'the call was cancelled', isError: true });
    expect(aborted).toBe(true);
    expect(recycled).toEqual([]);
  });

  test('long input, long previews and huge results are cut to size', async () => {
    callImpl = async () => ({ text: 'y'.repeat(150_000), isError: false });
    const outcome = await build().callTool(grant(), 'notes__read_note', { name: 'x'.repeat(5_000) }, never);
    expect(outcome.text.length).toBe(100_000);
    const [requested, result] = events as [CanonicalEvent, CanonicalEvent];
    expect(requested.type === 'tool.requested' && requested.data.input.length).toBe(2_000);
    expect(result.type === 'tool.result' && result.data.preview.length).toBe(500);
  });

  test('arguments that cannot be turned into JSON do not break the call', async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const outcome = await build().callTool(grant(), 'notes__read_note', circular, never);
    expect(outcome.isError).toBe(false);
  });

  test('when the request cannot be recorded the tool does not run', async () => {
    const gateway = build({
      emit: async () => {
        throw new Error('disk full');
      },
    });
    expect(await gateway.callTool(grant(), 'notes__read_note', {}, never)).toMatchObject({ isError: true });
    expect(calls).toEqual([]);
  });

  test('two calls at once keep their own ids and results', async () => {
    callImpl = async (_s, tool) => {
      await new Promise((resolve) => setTimeout(resolve, tool === 'list_notes' ? 15 : 1));
      return { text: tool, isError: false };
    };
    const gateway = build();
    const [first, second] = await Promise.all([
      gateway.callTool(grant(), 'notes__list_notes', {}, never),
      gateway.callTool(grant(), 'notes__read_note', {}, never),
    ]);
    expect([first.text, second.text]).toEqual(['list_notes', 'read_note']);
    const ids = events.filter((e) => e.type === 'tool.requested').map((e) => e.type === 'tool.requested' && e.data.toolId);
    expect(new Set(ids).size).toBe(2);
    for (const e of events) {
      if (e.type !== 'tool.result') continue;
      const requested = events.find((r) => r.type === 'tool.requested' && r.data.toolId === e.data.toolId);
      expect(requested?.type === 'tool.requested' && requested.data.name.endsWith(e.data.preview)).toBe(true);
    }
  });
});

describe('Gateway.warm', () => {
  test('starts every connector of the bot ahead of the engine, without recording anything', async () => {
    bots = [bot({ mcpServers: ['notes', 'files', 'broken', 'vanished'] })];
    await build().warm(grant());
    expect(listCalls.sort()).toEqual(['broken', 'files', 'notes']);
    expect(events).toEqual([]);
  });

  test('a connector that never answers does not hold the turn for long', async () => {
    serverTools.notes = [];
    const gateway = build({ warmTimeoutMs: 20 });
    const slow = gateway as unknown as { connectors: ConnectorPool };
    slow.connectors.listTools = () => new Promise(() => {});
    const started = Date.now();
    await gateway.warm(grant());
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test('an unknown bot is nothing to warm', async () => {
    await build().warm(grant('ghost'));
    expect(listCalls).toEqual([]);
  });
});

describe('a sensitive tool waits for a person', () => {
  const types = () => events.map((e) => e.type);
  const waiting = async () => {
    await vi.waitFor(() => expect(approvals.pending('dm-a')).toHaveLength(1));
    return approvals.pending('dm-a')[0]!;
  };
  const sensitive = (sensitiveTools: string[], change: Partial<BotConfig> = {}) => {
    bots = [bot({ sensitiveTools, ...change })];
  };

  test('approved: recorded as needed, then approved, and only then the connector is called', async () => {
    sensitive(['notes__read_note']);
    const pending = build().callTool(grant(), 'notes__read_note', { name: 'a.md' }, never);
    const toolId = await waiting();
    expect(types()).toEqual(['tool.requested', 'tool.approval_needed']);
    expect(events.map((e) => 'toolId' in e.data && e.data.toolId)).toEqual([toolId, toolId]);
    expect(calls).toEqual([]);

    approvals.decide('dm-a', toolId, 'approve');
    expect(await pending).toEqual({ text: 'read_note result', isError: false });
    expect(types()).toEqual(['tool.requested', 'tool.approval_needed', 'tool.approved', 'tool.result']);
    expect(calls).toEqual([{ server: 'notes', tool: 'read_note', args: { name: 'a.md' } }]);
    expect(events.at(-1)).toMatchObject({ data: { toolId, ok: true } });
  });

  test('denied: the connector is never called and the model is told why', async () => {
    sensitive(['notes__read_note']);
    const pending = build().callTool(grant(), 'notes__read_note', {}, never);
    approvals.decide('dm-a', await waiting(), 'deny');
    expect(await pending).toEqual({ text: 'the user denied this call', isError: true });
    expect(calls).toEqual([]);
    expect(types()).toEqual(['tool.requested', 'tool.approval_needed', 'tool.denied', 'tool.result']);
    expect(events[2]).toMatchObject({ data: { reason: 'user' } });
    expect(events[3]).toMatchObject({ data: { ok: false, preview: 'the user denied this call' } });
  });

  test('nobody answers: denied by timeout', async () => {
    sensitive(['notes__read_note']);
    approvals = new Approvals({ timeoutMs: 20 });
    const outcome = await build().callTool(grant(), 'notes__read_note', {}, never);
    expect(outcome).toEqual({ text: 'no one answered the approval request in time', isError: true });
    expect(calls).toEqual([]);
    expect(events[2]).toMatchObject({ type: 'tool.denied', data: { reason: 'timeout' } });
  });

  test('after one request went unanswered, later sensitive calls of that turn are denied at once: a model that retries cannot hold the turn for ever', async () => {
    sensitive(['notes__read_note']);
    approvals = new Approvals({ timeoutMs: 300 });
    const gateway = build();
    const turn = grant();
    await gateway.callTool(turn, 'notes__read_note', {}, never);
    events.length = 0;

    const started = Date.now();
    const again = await gateway.callTool(turn, 'notes__read_note', {}, never);
    expect(Date.now() - started).toBeLessThan(150);
    expect(again).toEqual({ text: 'no one answered the approval request in time', isError: true });
    expect(types()).toEqual(['tool.requested', 'tool.approval_needed', 'tool.denied', 'tool.result']);
    expect(events[2]).toMatchObject({ data: { reason: 'timeout' } });
    expect(calls).toEqual([]);

    // A tool that is not sensitive still runs, and so does the next turn.
    expect((await gateway.callTool(turn, 'notes__list_notes', {}, never)).isError).toBe(false);
    const next = gateway.callTool(grant(), 'notes__read_note', {}, never);
    await vi.waitFor(() => expect(approvals.pending('dm-a')).toHaveLength(1));
    approvals.decide('dm-a', approvals.pending('dm-a')[0]!, 'approve');
    expect((await next).isError).toBe(false);
  });

  test.each(['the turn is cancelled', 'the engine hangs up'])('%s while it waits: nothing runs', async (how) => {
    sensitive(['notes__read_note']);
    const turn = new AbortController();
    const client = new AbortController();
    const pending = build().callTool({ ...grant(), signal: turn.signal }, 'notes__read_note', {}, client.signal);
    await waiting();
    (how === 'the turn is cancelled' ? turn : client).abort();
    expect(await pending).toEqual({ text: 'the call was cancelled', isError: true });
    expect(calls).toEqual([]);
    expect(approvals.pending('dm-a')).toEqual([]);
    expect(events[2]).toMatchObject({ type: 'tool.denied', data: { reason: 'cancelled' } });
  });

  test('an approval that cannot be recorded does not run the tool', async () => {
    sensitive(['notes__read_note']);
    const gateway = build({
      emit: async (e) => {
        if (e.type === 'tool.approved') throw new Error('disk full');
        events.push(e);
      },
    });
    const pending = gateway.callTool(grant(), 'notes__read_note', {}, never);
    approvals.decide('dm-a', await waiting(), 'approve');
    const outcome = await pending;
    expect(outcome.isError).toBe(true);
    expect(outcome.text).toContain('could not be recorded');
    expect(calls).toEqual([]);
    expect(types()).toEqual(['tool.requested', 'tool.approval_needed', 'tool.result']);
  });

  test('a request for approval that cannot be recorded never waits and never runs', async () => {
    sensitive(['notes__read_note']);
    const gateway = build({
      emit: async (e) => {
        if (e.type === 'tool.approval_needed') throw new Error('disk full');
        events.push(e);
      },
    });
    const outcome = await gateway.callTool(grant(), 'notes__read_note', {}, never);
    expect(outcome.isError).toBe(true);
    expect(calls).toEqual([]);
    expect(approvals.pending('dm-a')).toEqual([]);
  });

  test('a tool that is not marked runs at once, with no approval events', async () => {
    sensitive(['notes__read_note']);
    await build().callTool(grant(), 'notes__list_notes', {}, never);
    expect(types()).toEqual(['tool.requested', 'tool.result']);
  });

  test('a tool the catalog says always asks waits for approval even when the bot marked nothing', async () => {
    sensitive([]);
    const gateway = build({ alwaysAsk: (server, tool) => server === 'notes' && tool === 'read_note' });
    const pending = gateway.callTool(grant(), 'notes__read_note', {}, never);
    const toolId = await waiting();
    expect(calls).toEqual([]);
    approvals.decide('dm-a', toolId, 'approve');
    expect((await pending).isError).toBe(false);
    expect(types()).toEqual(['tool.requested', 'tool.approval_needed', 'tool.approved', 'tool.result']);
  });

  test('another tool of that connector still runs at once', async () => {
    sensitive([]);
    await build({ alwaysAsk: (_server, tool) => tool === 'read_note' }).callTool(grant(), 'notes__list_notes', {}, never);
    expect(types()).toEqual(['tool.requested', 'tool.result']);
  });

  test('a call too long for the card is refused before anybody is asked: what cannot be shown whole is not approved', async () => {
    sensitive(['notes']);
    const outcome = await build().callTool(grant(), 'notes__read_note', { name: 'x'.repeat(2_000) }, never);
    expect(outcome.isError).toBe(true);
    expect(outcome.text).toMatch(/too long to be shown whole/);
    expect(types()).toEqual(['tool.requested', 'tool.result']);
    expect(calls).toEqual([]);
    expect(approvals.pending('dm-a')).toEqual([]);
  });

  test('a call that just fits the card is asked about', async () => {
    sensitive(['notes']);
    const name = 'x'.repeat(2_000 - '{"name":""}'.length);
    const pending = build().callTool(grant(), 'notes__read_note', { name }, never);
    approvals.decide('dm-a', await waiting(), 'approve');
    expect((await pending).isError).toBe(false);
    expect(events[0]!.type === 'tool.requested' && events[0]!.data.input).toBe(JSON.stringify({ name }));
  });

  describe('what the call would run is shown and pinned', () => {
    const script = (text: string) => ({ path: 'x.py', sha256: text.padEnd(64, '0').slice(0, 64).replace(/[^0-9a-f]/g, 'a'), text });

    test('the approval request carries the scripts; unchanged at approval, the call runs', async () => {
      sensitive(['notes']);
      const seen: unknown[] = [];
      const gateway = build({ inspect: async (server, tool, args) => (seen.push([server, tool, args]), { scripts: [script('print(1)')] }) });
      const pending = gateway.callTool(grant(), 'notes__read_note', { name: 'a.md' }, never);
      const toolId = await waiting();
      expect(events.find((e) => e.type === 'tool.approval_needed')!.data).toEqual({ toolId, scripts: [script('print(1)')] });
      approvals.decide('dm-a', toolId, 'approve');
      expect((await pending).isError).toBe(false);
      expect(calls).toHaveLength(1);
      expect(seen).toEqual([['notes', 'read_note', { name: 'a.md' }], ['notes', 'read_note', { name: 'a.md' }]]);
    });

    test('nothing to show leaves the request as it always was', async () => {
      sensitive(['notes']);
      const pending = build({ inspect: async () => ({ scripts: [] }) }).callTool(grant(), 'notes__read_note', {}, never);
      const toolId = await waiting();
      expect(events.find((e) => e.type === 'tool.approval_needed')!.data).toEqual({ toolId });
      approvals.decide('dm-a', toolId, 'approve');
      await pending;
    });

    test('a refusal ends the call before anybody is asked: no request for approval, nothing runs', async () => {
      sensitive(['notes']);
      const outcome = await build({ inspect: async () => ({ refuse: 'refused: long.py cannot be shown whole' }) }).callTool(grant(), 'notes__read_note', {}, never);
      expect(outcome).toEqual({ text: 'refused: long.py cannot be shown whole', isError: true });
      expect(types()).toEqual(['tool.requested', 'tool.result']);
      expect(calls).toEqual([]);
      expect(approvals.pending('dm-a')).toEqual([]);
    });

    test.each([
      ['the text changed', [script('print(2)')]],
      ['the file is gone', []],
      ['another file appeared', [script('print(1)'), { ...script('print(1)'), path: 'y.py' }]],
    ])('approved, but %s while it waited: the call does not run and the model is told', async (_name, after) => {
      sensitive(['notes']);
      let asked = 0;
      const gateway = build({ inspect: async () => ({ scripts: (asked += 1) === 1 ? [script('print(1)')] : after }) });
      const pending = gateway.callTool(grant(), 'notes__read_note', {}, never);
      approvals.decide('dm-a', await waiting(), 'approve');
      const outcome = await pending;
      expect(outcome.isError).toBe(true);
      expect(outcome.text).toMatch(/changed since it was approved/);
      expect(calls).toEqual([]);
      expect(types()).toEqual(['tool.requested', 'tool.approval_needed', 'tool.approved', 'tool.result']);
      expect(events.at(-1)!.data).toMatchObject({ ok: false });
    });

    test('approved, then refused at the second look (it no longer fits): does not run', async () => {
      sensitive(['notes']);
      let asked = 0;
      const gateway = build({ inspect: async () => ((asked += 1) === 1 ? { scripts: [script('a')] } : { refuse: 'refused: too long' }) });
      const pending = gateway.callTool(grant(), 'notes__read_note', {}, never);
      approvals.decide('dm-a', await waiting(), 'approve');
      expect((await pending).isError).toBe(true);
      expect(calls).toEqual([]);
    });

    test('a look that fails counts as a refusal: when in doubt it does not run', async () => {
      sensitive(['notes']);
      const outcome = await build({ inspect: async () => { throw new Error('EACCES /secret/path'); } }).callTool(grant(), 'notes__read_note', {}, never);
      expect(outcome.isError).toBe(true);
      expect(outcome.text).not.toContain('secret');
      expect(calls).toEqual([]);
      expect(types()).toEqual(['tool.requested', 'tool.result']);
    });

    test('a call that is not sensitive is not looked at', async () => {
      sensitive([]);
      let asked = 0;
      await build({ inspect: async () => ((asked += 1), { scripts: [] }) }).callTool(grant(), 'notes__read_note', {}, never);
      expect(asked).toBe(0);
    });
  });

  test('marking the connector covers every tool of it', async () => {
    sensitive(['notes']);
    const pending = build().callTool(grant(), 'notes__list_notes', {}, never);
    approvals.decide('dm-a', await waiting(), 'approve');
    expect((await pending).isError).toBe(false);
  });

  test('a sensitive internal tool does nothing before it is approved', async () => {
    sensitive(['delegate'], { internalTools: ['delegate'] });
    const pending = build().callTool(grant(), 'delegate', { botId: 'b', task: 'x' }, never);
    const toolId = await waiting();
    expect(internalRuns).toEqual([]);
    approvals.decide('dm-a', toolId, 'approve');
    expect(await pending).toEqual({ text: 'delegate done', isError: false });
    expect(internalRuns).toHaveLength(1);
  });

  test('a call that already asked keeps waiting when the bot is edited meanwhile', async () => {
    sensitive(['notes__read_note']);
    const pending = build().callTool(grant(), 'notes__read_note', {}, never);
    const toolId = await waiting();
    sensitive([]);
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual([]);
    approvals.decide('dm-a', toolId, 'deny');
    expect((await pending).isError).toBe(true);
  });

  test('two sensitive calls of one turn are decided independently', async () => {
    sensitive(['notes']);
    const gateway = build();
    const g = grant();
    const first = gateway.callTool(g, 'notes__read_note', { name: '1' }, never);
    const second = gateway.callTool(g, 'notes__read_note', { name: '2' }, never);
    await vi.waitFor(() => expect(approvals.pending('dm-a')).toHaveLength(2));
    const idOf = (name: string) =>
      events.find((e) => e.type === 'tool.requested' && e.data.input.includes(`"${name}"`))!.data as { toolId: string };
    approvals.decide('dm-a', idOf('2').toolId, 'approve');
    expect((await second).isError).toBe(false);
    expect(approvals.pending('dm-a')).toEqual([idOf('1').toolId]);
    approvals.decide('dm-a', idOf('1').toolId, 'deny');
    expect((await first).isError).toBe(true);
    expect(calls).toEqual([{ server: 'notes', tool: 'read_note', args: { name: '2' } }]);
  });
});

describe('a cancelled turn stops its tool calls', () => {
  test('a call in flight is aborted by the turn, not only by the engine hanging up', async () => {
    let aborted = false;
    callImpl = (_s, _t, _a, signal) =>
      new Promise(() => {
        signal.addEventListener('abort', () => (aborted = true));
      });
    const turn = new AbortController();
    const pending = build().callTool({ ...grant(), signal: turn.signal }, 'notes__read_note', {}, never);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    turn.abort();
    expect(await pending).toEqual({ text: 'the call was cancelled', isError: true });
    expect(aborted).toBe(true);
    expect(recycled).toEqual([]);
  });

  test('a call that arrives after the turn was cancelled does not run and records nothing', async () => {
    const turn = new AbortController();
    turn.abort();
    const outcome = await build().callTool({ ...grant(), signal: turn.signal }, 'notes__read_note', {}, never);
    expect(outcome).toEqual({ text: 'the call was cancelled', isError: true });
    expect(calls).toEqual([]);
    expect(events).toEqual([]);
  });
});
