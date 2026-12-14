// HTTP API of the core.
// Commands go in as plain HTTP requests; everything that happens comes out
// through one SSE stream. Clients never talk to an engine directly.
//
// Errors are stable English codes ({ error: 'turn_active' }), not sentences:
// the window owns the wording and its language.

import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import type { EventBus } from '../core/bus.ts';
import type { CanonicalEvent } from '../core/events.ts';
import { InvalidThreadIdError } from '../core/store.ts';
import type { DataSummary } from '../core/data.ts';
import type { Spending } from '../team/spending.ts';
import { parseTransfer, type TransferFile, type TransferImport, type TransferPreview } from '../team/transfer.ts';
import type { Driver, ProbeResult } from '../drivers/driver.ts';
import { InvalidProfileError, type Profile } from '../registry/profile.ts';
import type { Approvals } from '../gateway/approvals.ts';
import type { Gateway, ToolSpec } from '../gateway/gateway.ts';
import { mountGateway } from '../gateway/http.ts';
import { DailyCapError, ScheduleBusyError, ScheduleTargetError, type ScheduleNotice, type Scheduler } from '../schedule/scheduler.ts';
import { InvalidScheduleError, UnknownScheduleError, type Schedules } from '../schedule/schedules.ts';
import type { TurnTokens } from '../gateway/tokens.ts';
import {
  BotNotInThreadError,
  EmptyMessageError,
  EngineUnavailableError,
  ThreadHasNoBotsError,
  TurnActiveError,
  UnknownAddresseeError,
  UnknownBotError,
  type Harness,
} from '../harness/harness.ts';
import type { McpServerEntry } from '../registry/mcp-catalog.ts';
import type { ModelTable } from '../router/models.ts';
import type { TeamInstall } from '../team/example-team.ts';
import { GROUP_PREFIX, InvalidThreadError, ThreadLimitError, UnknownThreadError, type ThreadInput, type ThreadRegistry } from '../registry/threads.ts';
import { InvalidMcpServerError, McpServerLimitError, UnknownMcpServerError, type McpServerInput, type UserMcpServers } from '../registry/user-mcp.ts';
import { BotLimitError, INTERNAL_TOOLS, InvalidBotError, type BotInput, type BotRegistry } from '../registry/registry.ts';

const MAX_TEXT_LENGTH = 200_000;
const PING_INTERVAL_MS = 15_000;
/** A client this far behind is dropped; it reconnects and re-reads the history. */
const MAX_PENDING_EVENTS = 5_000;
/** Probing an engine starts a process; the answer is reused for this long. */
const PROBE_CACHE_MS = 30_000;

/** Thrown when a bot with a turn running is edited or deleted. */
class BotBusyError extends Error {}

const messageBody = z.object({
  /** Needed in a conversation with one bot. In a thread with several, the text says who it is for. */
  botId: z.string().min(1).optional(),
  text: z
    .string()
    .max(MAX_TEXT_LENGTH)
    .refine((value) => value.trim() !== ''),
});

// Shape only. Strict on purpose: a body cannot carry an id, a command or
// anything else the registry does not expect. Values are judged by the registry.
const botBody = z.strictObject({
  name: z.string(),
  instructions: z.string(),
  model: z.string(),
  mcpServers: z.array(z.string()),
  internalTools: z.array(z.string()).optional(),
  sensitiveTools: z.array(z.string()).optional(),
  allowedEngines: z.array(z.string()).optional(),
  avatar: z.string().optional(),
});

// Shape only, as for a bot: the registry judges the values.
const threadBody = z.strictObject({ title: z.string(), botIds: z.array(z.string()), defaultBotId: z.string() });

/** Sent on the event stream when the list of threads changed. Not an event of any thread: nothing is stored. */
const THREADS_CHANGED = 'threads.changed';
/** Sent when a schedule was made, changed, removed or ran. Nothing is stored. */
const SCHEDULES_CHANGED = 'schedules.changed';
/** How a scheduled run went: names and an outcome, never text of a conversation. */
const SCHEDULE_RUN = 'schedule.run';

/** A named frame on the event stream, next to the plain events. */
type Frame = { frame: string; data: string };

const decisionBody = z.strictObject({ decision: z.enum(['approve', 'deny']) });

export type AppDeps = {
  harness: Harness;
  registry: Pick<BotRegistry, 'create' | 'update' | 'remove'>;
  /** The threads with several bots. Optional so the API can be tested without them. */
  threads?: Pick<ThreadRegistry, 'list' | 'create' | 'update' | 'remove' | 'forgetBot'>;
  drivers: Record<string, Driver>;
  mcpCatalog: Record<string, McpServerEntry>;
  bus: EventBus;
  /** Per-launch secret. Without it any page open in the browser could drive the core. */
  token: string;
  allowedOrigins: string[];
  /** Creates the bots of the example team that are not there yet. */
  exampleTeam?: () => Promise<TeamInstall>;
  /** Reads the router's model table. */
  models?: () => Promise<ModelTable>;
  /** Where that table is on disk, to tell the person which file to edit. */
  modelsFile?: string;
  /** About the person, rules for every bot, limits. */
  profile?: Pick<Profile, 'get' | 'update'>;
  /** The app's version, from its package.json. Absent when it could not be read. */
  version?: string | null;
  /** Bots and the person's connectors as one file, and bots created from such a file. Never adds a connector. */
  transfer?: { export(): TransferFile; preview(file: TransferFile): TransferPreview; importBots(file: TransferFile): Promise<TransferImport> };
  /** What each bot used since a moment, or in all the history when null. */
  spending?: (since: Date | null) => Promise<Spending>;
  /** The clock. Only tests change it. */
  now?: () => Date;
  /** What is on disk, and deleting the conversations nobody owns. */
  data?: { summary(): Promise<DataSummary>; removeOrphans(): Promise<{ removed: string[]; bytes: number }> };
  /** The calls waiting for a person. Only this API, behind the window token, settles them. */
  approvals?: Pick<Approvals, 'decide'>;
  /** Starts a connector if needed and lists its tools, for the bot editor. */
  listConnectorTools?: (name: string) => Promise<ToolSpec[]>;
  /**
   * MCP servers the person added. Adding one makes a command runnable, so it
   * takes a secret only the shell has (`shellToken`); without one, nothing is added.
   */
  userMcp?: {
    servers: Pick<UserMcpServers, 'list' | 'check' | 'add' | 'remove'>;
    shellToken: string | null;
    /** Ends the process of a server that was removed. */
    forget(name: string): Promise<void>;
  };
  /** The schedules and the scheduler that runs them. */
  schedules?: {
    store: Pick<Schedules, 'list' | 'get' | 'create' | 'update' | 'remove' | 'onChange'>;
    scheduler: Pick<Scheduler, 'runNow' | 'startedToday'>;
    cap: () => number;
    /** The field that does not fit when this bot cannot be reached in this conversation, or null. */
    refuses(botId: string, threadId: string): 'botId' | 'threadId' | null;
    onRun(listener: (notice: ScheduleNotice) => void): () => void;
  };
  /** The MCP endpoint for engines. Optional so the API can be tested without it. */
  gateway?: { gateway: Pick<Gateway, 'listTools' | 'callTool'>; tokens: TurnTokens };
};

function tokenMatches(header: string | undefined, token: string): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice('Bearer '.length));
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const SPENDING_DAYS = ['1', '7', '30'];
/** Fifty bots of twenty thousand characters fit in half of this. */
const MAX_IMPORT_CHARS = 2_000_000;

export function createApp(deps: AppDeps): Hono {
  const { harness, bus, registry, drivers, mcpCatalog, token, allowedOrigins } = deps;

  let probed: { at: number; result: Promise<({ id: string } & ProbeResult)[]> } | null = null;
  function probeEngines(fresh = false) {
    if (fresh || probed === null || Date.now() - probed.at > PROBE_CACHE_MS) {
      const result = Promise.all(
        Object.entries(drivers).map(async ([id, driver]) => {
          // An engine that cannot even be probed is, for the window, not installed.
          const probe = await driver.probe().catch((): ProbeResult => ({ installed: false, loggedIn: false, models: [] }));
          const version = typeof probe.version === 'string' ? probe.version.split('\n')[0]!.slice(0, 80) : '';
          return { id, installed: probe.installed, loggedIn: probe.loggedIn, models: probe.models, ...(version === '' ? {} : { version }) };
        }),
      );
      probed = { at: Date.now(), result };
    }
    return probed.result;
  }
  /** Every open event stream; each is told when the list of threads changes. */
  const threadWatchers = new Set<() => void>();
  const announceThreads = () => {
    for (const tell of threadWatchers) tell();
  };

  const app = new Hono();

  // The gateway route comes before everything else: it has its own auth (a turn
  // token, not the window's) and must not get the CORS headers a page needs.
  if (deps.gateway) mountGateway(app, deps.gateway);

  // CORS runs first so a preflight (which carries no token) is answered here.
  app.use(
    '*',
    cors({
      origin: (origin) => (allowedOrigins.includes(origin) ? origin : null),
      allowHeaders: ['Authorization', 'Content-Type'],
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    }),
  );

  app.get('/health', (c) => c.json({ ok: true }));

  app.use('*', async (c, next) => {
    if (!tokenMatches(c.req.header('Authorization'), token)) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    await next();
  });

  app.get('/bots', (c) => c.json({ bots: harness.listBots() }));

  // Runs inside the registry's queue, right before the change, so a turn that
  // started while the request waited is still seen.
  function refuseIfBusy(botId: string): void {
    if (harness.isBotBusy(botId)) throw new BotBusyError();
  }

  app.post('/bots', async (c) => {
    const body = botBody.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: 'invalid_body' }, 400);
    return c.json({ bot: await registry.create(body.data as BotInput) }, 201);
  });

  app.put('/bots/:id', async (c) => {
    const body = botBody.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: 'invalid_body' }, 400);
    const id = c.req.param('id');
    return c.json({ bot: await registry.update(id, body.data as BotInput, () => refuseIfBusy(id)) });
  });

  // The conversation stays on disk: deleting a bot only removes its configuration.
  app.delete('/bots/:id', async (c) => {
    const id = c.req.param('id');
    await registry.remove(id, () => refuseIfBusy(id));
    // A thread must not keep naming a bot that is gone.
    if (deps.threads && (await deps.threads.forgetBot(id)).length > 0) announceThreads();
    return c.json({ deleted: true });
  });

  app.get('/about', (c) => c.json({ version: deps.version ?? null }));

  app.get('/export', (c) => (deps.transfer ? c.json(deps.transfer.export()) : c.json({ error: 'not_found' }, 404)));

  /** The file a person handed in, or null when it is not one. */
  async function transferFile(c: { req: { text(): Promise<string> } }): Promise<TransferFile | null> {
    try {
      const text = await c.req.text();
      return text.length > MAX_IMPORT_CHARS ? null : parseTransfer(JSON.parse(text));
    } catch {
      return null;
    }
  }

  app.post('/import/preview', async (c) => {
    if (!deps.transfer) return c.json({ error: 'not_found' }, 404);
    const file = await transferFile(c);
    return file === null ? c.json({ error: 'invalid_import' }, 400) : c.json(deps.transfer.preview(file));
  });

  // Creates bots only. A connector in the file is added by the person, one at a time, through the shell's box.
  let importQueue: Promise<unknown> = Promise.resolve();
  app.post('/import/bots', async (c) => {
    const transfer = deps.transfer;
    if (!transfer) return c.json({ error: 'not_found' }, 404);
    const file = await transferFile(c);
    if (file === null) return c.json({ error: 'invalid_import' }, 400);
    const run = importQueue.then(() => transfer.importBots(file));
    importQueue = run.catch(() => {});
    return c.json(await run);
  });

  // `days` is 1, 7 or 30; left out, the whole history.
  app.get('/spending', async (c) => {
    if (!deps.spending) return c.json({ error: 'not_found' }, 404);
    const asked = c.req.query('days');
    if (asked !== undefined && !SPENDING_DAYS.includes(asked)) return c.json({ error: 'invalid_period' }, 400);
    const days = asked === undefined ? null : Number(asked);
    const since = days === null ? null : new Date((deps.now?.() ?? new Date()).getTime() - days * 86_400_000);
    return c.json({ days, since: since?.toISOString() ?? null, ...(await deps.spending(since)) });
  });

  app.get('/data', async (c) => {
    if (!deps.data) return c.json({ error: 'not_found' }, 404);
    return c.json({ ...(await deps.data.summary()), modelsFile: deps.modelsFile ?? null });
  });

  // Cannot be undone. The window asks the person first; here the window token is what counts.
  app.delete('/data/orphans', async (c) => {
    if (!deps.data) return c.json({ error: 'not_found' }, 404);
    return c.json(await deps.data.removeOrphans());
  });

  app.get('/profile', (c) => (deps.profile ? c.json({ profile: deps.profile.get() }) : c.json({ error: 'not_found' }, 404)));

  app.put('/profile', async (c) => {
    if (!deps.profile) return c.json({ error: 'not_found' }, 404);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'invalid_body' }, 400);
    }
    try {
      return c.json({ profile: await deps.profile.update(body) });
    } catch (error) {
      if (error instanceof InvalidProfileError) return c.json({ error: 'invalid_profile', field: error.field }, 400);
      throw error;
    }
  });

  // `fresh=1`: the person installed or logged in an engine and asked to look again.
  app.get('/engines', async (c) => c.json({ engines: await probeEngines(c.req.query('fresh') === '1') }));

  // A built-in server shows name and description only. One the person added
  // also shows its command, but never the value of a variable.
  app.get('/mcp-servers', (c) => {
    if (deps.userMcp) return c.json({ servers: deps.userMcp.servers.list(), canAdd: deps.userMcp.shellToken !== null });
    return c.json({ servers: Object.values(mcpCatalog).map(({ name, description }) => ({ name, description, builtIn: true })), canAdd: false });
  });

  // Would this server be accepted? The window asks before the shell shows its box.
  app.post('/mcp-servers/check', async (c) => {
    if (!deps.userMcp) return c.json({ error: 'not_found' }, 404);
    deps.userMcp.servers.check((await c.req.json().catch(() => undefined)) as McpServerInput);
    return c.json({ ok: true });
  });

  // Adding a server makes a command runnable on this machine. The window token
  // is not enough: the shell sends its own secret after a person confirmed the
  // exact command in a box the page cannot reach.
  app.post('/mcp-servers', async (c) => {
    const user = deps.userMcp;
    if (!user) return c.json({ error: 'not_found' }, 404);
    const given = c.req.header('X-Trama-Shell');
    if (user.shellToken === null || user.shellToken === '' || !tokenMatches(`Bearer ${given ?? ''}`, user.shellToken)) {
      return c.json({ error: 'shell_only' }, 403);
    }
    const server = await user.servers.add((await c.req.json().catch(() => undefined)) as McpServerInput);
    return c.json({ server }, 201);
  });

  // Removing runs nothing, so the window may do it. A bot that still names the
  // server shows it as not loaded.
  app.delete('/mcp-servers/:name', async (c) => {
    if (!deps.userMcp) return c.json({ error: 'not_found' }, 404);
    const name = c.req.param('name');
    await deps.userMcp.servers.remove(name);
    await deps.userMcp.forget(name).catch((error: unknown) => console.error(`api: could not stop connector ${name}`, error));
    return c.json({ deleted: true });
  });

  // What a connector offers, so a person can mark which of its tools need
  // approval. The raw error of a connector that does not start stays in the log.
  app.get('/mcp-servers/:name/tools', async (c) => {
    const name = c.req.param('name');
    if (!Object.hasOwn(mcpCatalog, name) || !deps.listConnectorTools) return c.json({ error: 'not_found' }, 404);
    try {
      const tools = await deps.listConnectorTools(name);
      const asks = mcpCatalog[name]?.alwaysAsk ?? [];
      return c.json({ tools: tools.map((tool) => ({ name: tool.name, description: tool.description, ...(asks.includes(tool.name) ? { alwaysAsks: true } : {}) })) });
    } catch (error) {
      console.error(`api: connector ${name} could not list its tools`, error);
      return c.json({ error: 'connector_unavailable' }, 502);
    }
  });

  // One install at a time: two clicks at once would each see no team and create it twice.
  let teamQueue: Promise<unknown> = Promise.resolve();
  app.post('/example-team', async (c) => {
    const install = deps.exampleTeam;
    if (!install) return c.json({ error: 'not_found' }, 404);
    const run = teamQueue.then(install);
    teamQueue = run.catch(() => {});
    const result = await run;
    return c.json(result, result.created.length > 0 ? 201 : 200);
  });

  /** Tools of the core itself that a bot can be given. The window shows them as checkboxes. */
  app.get('/internal-tools', (c) => c.json({ tools: INTERNAL_TOOLS }));

  /** The router's model table, for reading. It is edited as a file, never through the API. */
  app.get('/models', async (c) => {
    if (!deps.models) return c.json({ error: 'not_found' }, 404);
    return c.json(await deps.models());
  });

  app.get('/models/file', (c) => (deps.modelsFile ? c.json({ file: deps.modelsFile }) : c.json({ error: 'not_found' }, 404)));

  // The window token is enough for all of these: a schedule only sends a request,
  // and a scheduled turn waits for approval like any other.
  async function jsonBody(c: { req: { json(): Promise<unknown> } }): Promise<{ ok: true; value: unknown } | { ok: false }> {
    try {
      return { ok: true, value: await c.req.json() };
    } catch {
      return { ok: false };
    }
  }
  const stringField = (value: unknown, key: string) => (typeof value === 'object' && value !== null && typeof (value as Record<string, unknown>)[key] === 'string' ? ((value as Record<string, unknown>)[key] as string) : undefined);

  app.get('/schedules', (c) => {
    const s = deps.schedules;
    if (!s) return c.json({ error: 'not_found' }, 404);
    return c.json({ schedules: s.store.list(), today: { started: s.scheduler.startedToday(), cap: s.cap() } });
  });

  app.post('/schedules', async (c) => {
    const s = deps.schedules;
    if (!s) return c.json({ error: 'not_found' }, 404);
    const body = await jsonBody(c);
    if (!body.ok) return c.json({ error: 'invalid_body' }, 400);
    const botId = stringField(body.value, 'botId');
    const threadId = stringField(body.value, 'threadId');
    if (botId !== undefined && threadId !== undefined) {
      const field = s.refuses(botId, threadId);
      if (field !== null) throw new InvalidScheduleError(field);
    }
    return c.json({ schedule: await s.store.create(body.value, 'person') }, 201);
  });

  app.put('/schedules/:id', async (c) => {
    const s = deps.schedules;
    if (!s) return c.json({ error: 'not_found' }, 404);
    const body = await jsonBody(c);
    if (!body.ok) return c.json({ error: 'invalid_body' }, 400);
    const id = c.req.param('id');
    const old = s.store.get(id);
    if (!old) throw new UnknownScheduleError(id);
    const botId = stringField(body.value, 'botId');
    const threadId = stringField(body.value, 'threadId');
    if (botId !== undefined || threadId !== undefined) {
      const field = s.refuses(botId ?? old.botId, threadId ?? old.threadId);
      if (field !== null) throw new InvalidScheduleError(field);
    }
    return c.json({ schedule: await s.store.update(id, body.value) });
  });

  app.delete('/schedules/:id', async (c) => {
    const s = deps.schedules;
    if (!s) return c.json({ error: 'not_found' }, 404);
    await s.store.remove(c.req.param('id'));
    return c.json({ deleted: true });
  });

  app.post('/schedules/:id/run', async (c) => {
    const s = deps.schedules;
    if (!s) return c.json({ error: 'not_found' }, 404);
    return c.json(await s.scheduler.runNow(c.req.param('id')), 202);
  });

  app.get('/threads', (c) => c.json({ threads: deps.threads?.list() ?? [] }));

  // Runs inside the registry's queue, right before the change: a thread is not
  // changed under a turn that is running in it.
  function refuseIfRunning(threadId: string): void {
    if (harness.isThreadBusy(threadId)) throw new TurnActiveError(threadId);
  }

  app.post('/threads', async (c) => {
    if (!deps.threads) return c.json({ error: 'not_found' }, 404);
    const body = threadBody.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: 'invalid_body' }, 400);
    const thread = await deps.threads.create(body.data as ThreadInput);
    announceThreads();
    return c.json({ thread }, 201);
  });

  app.put('/threads/:id', async (c) => {
    if (!deps.threads) return c.json({ error: 'not_found' }, 404);
    const body = threadBody.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: 'invalid_body' }, 400);
    const id = c.req.param('id');
    const thread = await deps.threads.update(id, body.data as ThreadInput, () => refuseIfRunning(id));
    announceThreads();
    return c.json({ thread });
  });

  // What was said stays on disk: deleting a thread only removes it from the list.
  app.delete('/threads/:id', async (c) => {
    if (!deps.threads) return c.json({ error: 'not_found' }, 404);
    const id = c.req.param('id');
    await deps.threads.remove(id, () => refuseIfRunning(id));
    announceThreads();
    return c.json({ deleted: true });
  });

  app.get('/threads/:id/events', async (c) => {
    return c.json({ events: await harness.history(c.req.param('id')) });
  });

  app.post('/threads/:id/messages', async (c) => {
    const raw = await c.req.json().catch(() => undefined);
    const body = messageBody.safeParse(raw);
    if (!body.success) return c.json({ error: 'invalid_body' }, 400);

    const threadId = c.req.param('id');
    // Only a thread with several bots can work out the bot from the text.
    if (body.data.botId === undefined && !threadId.startsWith(GROUP_PREFIX)) return c.json({ error: 'invalid_body' }, 400);

    const { turnId, botId } = await harness.sendMessage({
      threadId,
      ...(body.data.botId === undefined ? {} : { botId: body.data.botId }),
      text: body.data.text,
    });
    return c.json({ turnId, botId }, 202);
  });

  // A person answers a sensitive tool call. An engine cannot reach this route:
  // its turn token is not the window token.
  app.post('/threads/:id/approvals/:toolId', async (c) => {
    const body = decisionBody.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: 'invalid_body' }, 400);
    const result = deps.approvals?.decide(c.req.param('id'), c.req.param('toolId'), body.data.decision) ?? 'unknown';
    if (result === 'unknown') return c.json({ error: 'approval_not_found' }, 404);
    return c.body(null, 204);
  });

  app.post('/turns/:id/cancel', (c) => {
    return c.json({ cancelled: harness.cancelTurn(c.req.param('id')) });
  });

  app.get('/events', (c) => {
    return streamSSE(c, async (stream) => {
      const pending: (CanonicalEvent | Frame)[] = [];
      let closed = false;
      let wake: (() => void) | null = null;

      const unsubscribe = bus.subscribe((event) => {
        pending.push(event);
        wake?.();
      });
      const isFrame = (item: CanonicalEvent | Frame): item is Frame => 'frame' in item;
      /** A list changed. One notice is enough however many changes are waiting. */
      const changed = (frame: string) => () => {
        if (!pending.some((item) => isFrame(item) && item.frame === frame)) pending.push({ frame, data: '{}' });
        wake?.();
      };
      const tell = changed(THREADS_CHANGED);
      threadWatchers.add(tell);
      const stopSchedules = deps.schedules?.store.onChange(changed(SCHEDULES_CHANGED)) ?? (() => {});
      const stopRuns =
        deps.schedules?.onRun((notice) => {
          const { scheduleId, name, botId, outcome } = notice;
          pending.push({ frame: SCHEDULE_RUN, data: JSON.stringify({ scheduleId, name, botId, outcome }) });
          wake?.();
        }) ?? (() => {});
      stream.onAbort(() => {
        closed = true;
        threadWatchers.delete(tell);
        stopSchedules();
        stopRuns();
        unsubscribe();
        wake?.();
      });

      try {
        // Tells the client the subscription is live, so it can fetch history
        // knowing no event will fall in the gap.
        await stream.write(': connected\n\n');
        while (!closed) {
          while (pending.length > 0 && !closed) {
            if (pending.length > MAX_PENDING_EVENTS) {
              closed = true;
              break;
            }
            const next = pending.shift()!;
            // A named frame: a client that reads only plain `data:` frames as events is not confused by it.
            await stream.write(isFrame(next) ? `event: ${next.frame}\ndata: ${next.data}\n\n` : `data: ${JSON.stringify(next)}\n\n`);
          }
          if (closed) break;

          const timedOut = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => resolve(true), PING_INTERVAL_MS);
            timer.unref?.();
            wake = () => {
              clearTimeout(timer);
              resolve(false);
            };
          });
          wake = null;
          if (timedOut && !closed) await stream.write(': ping\n\n');
        }
      } finally {
        threadWatchers.delete(tell);
        stopSchedules();
        stopRuns();
        unsubscribe();
      }
    });
  });

  app.notFound((c) => c.json({ error: 'not_found' }, 404));

  app.onError((error, c) => {
    if (error instanceof InvalidThreadIdError) return c.json({ error: 'invalid_thread_id' }, 400);
    if (error instanceof UnknownBotError) return c.json({ error: 'unknown_bot' }, 404);
    if (error instanceof TurnActiveError) return c.json({ error: 'turn_active' }, 409);
    if (error instanceof InvalidMcpServerError) return c.json({ error: 'invalid_mcp_server', field: error.field }, 400);
    if (error instanceof McpServerLimitError) return c.json({ error: 'mcp_server_limit' }, 409);
    if (error instanceof UnknownMcpServerError) return c.json({ error: 'not_found' }, 404);
    if (error instanceof InvalidBotError) return c.json({ error: 'invalid_bot', field: error.field }, 400);
    if (error instanceof EngineUnavailableError) return c.json({ error: 'engine_unavailable' }, 409);
    if (error instanceof BotBusyError) return c.json({ error: 'bot_busy' }, 409);
    if (error instanceof BotLimitError) return c.json({ error: 'bot_limit' }, 409);
    if (error instanceof InvalidThreadError) return c.json({ error: 'invalid_thread', field: error.field }, 400);
    if (error instanceof ThreadLimitError) return c.json({ error: 'thread_limit' }, 409);
    if (error instanceof UnknownThreadError) return c.json({ error: 'unknown_thread' }, 404);
    if (error instanceof UnknownAddresseeError) return c.json({ error: 'unknown_addressee' }, 400);
    if (error instanceof BotNotInThreadError) return c.json({ error: 'bot_not_in_thread' }, 400);
    if (error instanceof EmptyMessageError) return c.json({ error: 'empty_message' }, 400);
    if (error instanceof ThreadHasNoBotsError) return c.json({ error: 'thread_has_no_bots' }, 409);
    if (error instanceof InvalidScheduleError) return c.json({ error: 'invalid_schedule', field: error.field }, 400);
    if (error instanceof UnknownScheduleError) return c.json({ error: 'unknown_schedule' }, 404);
    if (error instanceof ScheduleBusyError) return c.json({ error: 'schedule_busy' }, 409);
    if (error instanceof DailyCapError) return c.json({ error: 'daily_cap' }, 429);
    if (error instanceof ScheduleTargetError) return c.json({ error: 'schedule_target', reason: error.reason }, 409);
    console.error('api: unexpected error', error);
    return c.json({ error: 'internal' }, 500);
  });

  return app;
}
