// Entry point of the core process.
// The desktop shell starts this as a child process, reads the port from the
// TRAMA_LISTENING line and talks to it over HTTP and SSE like any client.

import type { Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { EventBus } from '../core/bus.ts';
import { LEGACY_HOME_NAME, migrateLegacyHome, staleEnvNames } from '../core/migrate-home.ts';
import { resolveHome, ThreadStore } from '../core/store.ts';
import { ClaudeDriver } from '../drivers/claude.ts';
import type { Driver } from '../drivers/driver.ts';
import { removeOrphans, summarizeData } from '../core/data.ts';
import { spendingOf } from '../team/spending.ts';
import { exportOf, importBots, previewTransfer } from '../team/transfer.ts';
import { FakeDriver, loadFakeScript } from '../drivers/fake.ts';
import { Profile } from '../registry/profile.ts';
import { Connectors } from '../gateway/connectors.ts';
import { Approvals } from '../gateway/approvals.ts';
import { Gateway } from '../gateway/gateway.ts';
import { internalTools } from '../gateway/internal-tools.ts';
import { TurnTokens } from '../gateway/tokens.ts';
import { Harness } from '../harness/harness.ts';
import { loadMcpCatalog } from '../registry/mcp-catalog.ts';
import { createShellInspector } from '../gateway/shell-scripts.ts';
import { createLostNoteInspector, eachInspector } from '../gateway/lost-notes.ts';
import { UserMcpServers } from '../registry/user-mcp.ts';
import { loadModelTable } from '../router/models.ts';
import { RateLimits, type Available } from '../router/router.ts';
import { installTeam, loadExampleTeam } from '../team/example-team.ts';
import { ThreadRegistry } from '../registry/threads.ts';
import { BotRegistry, parseDefaultBots, type BotConfig } from '../registry/registry.ts';
import { Scheduler, type ScheduleNotice } from '../schedule/scheduler.ts';
import { Schedules } from '../schedule/schedules.ts';
import { watchTurnEnds } from '../schedule/turn-ends.ts';
import { createApp } from './server.ts';

const SHUTDOWN_GRACE_MS = 5_000;
const REPO_ROOT = join(import.meta.dirname, '../..');

// Inside the packaged app the core runs on the app's own binary, which behaves
// as Node only because of this variable. It is read once and removed: a child
// that inherited it (an engine CLI, say) and was itself an Electron app would
// open as Node. Only an MCP server whose command is `node` gets it back.
const RUNS_ON_ELECTRON = process.env.ELECTRON_RUN_AS_NODE === '1';
delete process.env.ELECTRON_RUN_AS_NODE;

function fail(message: string): never {
  console.error(`trama core: ${message}`);
  process.exit(1);
}

function readPort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 0;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    fail(`TRAMA_PORT must be an integer between 0 and 65535, got ${JSON.stringify(raw)}`);
  }
  return port;
}

// First of all: a variable under the project's old prefix is a mistake to fix, not something to ignore.
const stale = staleEnvNames(process.env);
if (stale.length > 0) {
  fail(`these variables are no longer read: ${stale.map(({ old, now }) => `${old} (now ${now})`).join(', ')}`);
}

const token = process.env.TRAMA_TOKEN;
if (!token) fail('TRAMA_TOKEN is required; the desktop shell generates one per launch');
// The shell's own secret: what lets it, and never the page, add an MCP server.
// Read once and removed, so no process the core starts inherits it. This is not a wall against a
// process of the same user (it can read this process's first environment): it keeps the page out.
const shellToken = (process.env.TRAMA_SHELL_TOKEN ?? '') === '' ? null : process.env.TRAMA_SHELL_TOKEN!;
delete process.env.TRAMA_SHELL_TOKEN;
if (shellToken === token) fail('TRAMA_SHELL_TOKEN must differ from TRAMA_TOKEN');

const port = readPort(process.env.TRAMA_PORT);
const allowedOrigins = (process.env.TRAMA_ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const scriptPath =
  process.env.TRAMA_FAKE_SCRIPT ?? join(REPO_ROOT, 'config/fake-script.json');

const bus = new EventBus();
const home = resolveHome();
// Before anything opens a file in it: the data folder of the project's old name, if it is still there.
{
  const legacy = join(homedir(), LEGACY_HOME_NAME);
  const explicit = (process.env.TRAMA_HOME ?? '').trim() !== '';
  const migration = await migrateLegacyHome({ explicit, home, legacy }).catch((error: unknown) =>
    fail(
      `could not move the old data folder ${legacy} to ${home}: ${error instanceof Error ? error.message : String(error)}. ` +
        'Move it by hand, or set TRAMA_HOME to the folder to use.',
    ),
  );
  if (migration === 'moved') console.error(`trama core: moved the old data folder ${legacy} to ${home}`);
  if (migration === 'both_exist') console.error(`trama core: using ${home}; the old data folder ${legacy} was not moved because both exist`);
}
/** What the core runs to reach the claude CLI: found through the PATH unless a full path is given. */
const CLAUDE_COMMAND = process.env.TRAMA_CLAUDE_BIN || 'claude';
const store = new ThreadStore(home);
const drivers: Record<string, Driver> = {
  fake: new FakeDriver(await loadFakeScript(scriptPath)),
  // Its own empty folder: the CLI must not pick up files from wherever the app was started.
  claude: new ClaudeDriver({
    command: CLAUDE_COMMAND,
    cwd: join(home, 'engines', 'claude'),
  }),
};
/** Engines the app has a driver for, and the models each one offers. */
const ENGINE_MODELS: Record<string, string[]> = {
  claude: ['haiku', 'sonnet', 'opus', 'fable'],
  fake: ['fast', 'careful'],
};

// MCP servers: the built-in ones from a file of the app, plus the ones the
// person added, each confirmed in a box of the shell before it got here.
const MCP_RUNTIME = { execPath: process.execPath, electron: RUNS_ON_ELECTRON };
const builtInMcp = await loadMcpCatalog(join(REPO_ROOT, 'config/mcp-servers.json'), REPO_ROOT, MCP_RUNTIME, home);
const userMcp = await UserMcpServers.open({ file: join(home, 'mcp-servers.json'), builtIn: builtInMcp, runtime: MCP_RUNTIME });
/** One object, changed in place when a server is added or removed. */
const mcpCatalog = userMcp.entries;
/**
 * The bots a new data folder starts with. TRAMA_DEFAULT_BOTS names another
 * file: the tests use it to start with bots on the fake engine.
 */
async function loadDefaultBots(): Promise<BotConfig[]> {
  const file = (process.env.TRAMA_DEFAULT_BOTS ?? '').trim() || join(REPO_ROOT, 'config/default-bots.json');
  try {
    return parseDefaultBots(JSON.parse(await readFile(file, 'utf8')));
  } catch (error) {
    return fail(`the starting bots in ${file} could not be read: ${(error as Error).message}`);
  }
}

const registry = await BotRegistry.open({
  file: join(home, 'bots.json'),
  defaults: await loadDefaultBots(),
  engines: () => ENGINE_MODELS,
  mcpServers: () => userMcp.names(),
});

// Threads with several bots. A conversation with one bot needs no entry here.
const threads = await ThreadRegistry.open({ file: join(home, 'threads.json'), botIds: () => registry.list().map((bot) => bot.id) });

// The router: picks the model for bots in `auto`. The table is a file the user
// edits; it is read again at every turn.
const loadModels = () => loadModelTable(join(home, 'models.yaml'), join(REPO_ROOT, 'config/models.yaml'));
await loadModels();
/** Asking an engine whether it is there starts a process, so the answer is kept for a while. */
const AVAILABLE_TTL_MS = 60_000;
let availableCache: { at: number; value: Promise<Available> } | null = null;
function availableModels(): Promise<Available> {
  if (availableCache === null || Date.now() - availableCache.at > AVAILABLE_TTL_MS) {
    const value = (async () => {
      const found: Available = {};
      await Promise.all(
        Object.entries(drivers).map(async ([id, driver]) => {
          const probe = await driver.probe().catch(() => null);
          if (probe?.installed && probe.loggedIn) found[id] = probe.models;
        }),
      );
      return found;
    })();
    availableCache = { at: Date.now(), value };
  }
  return availableCache.value;
}

// The gateway: the one MCP server every engine is given. The harness hands each
// turn a token; the gateway uses it to know which bot is calling.
const tokens = new TurnTokens();
const connectors = new Connectors(mcpCatalog);
/** Known only once the server is listening; until then a turn would get no tools. */
let gatewayUrl: string | null = null;
// Requests sent to a bot at a set time, made by the person or by a bot.
const schedules = await Schedules.open({ file: join(home, 'schedules.json'), now: () => new Date() });

// About the person, rules for every bot and the limits: read at each turn and each call.
const profile = await Profile.open({ file: join(home, 'settings.json') });

/** The conversations that have an owner: one per bot, and each group. */
const liveThreadIds = () => [...registry.list().map((bot) => `dm-${bot.id}`), ...threads.list().map((thread) => thread.id)];

const harness = new Harness({
  profile: () => profile.get(),
  bus,
  store,
  drivers,
  bots: registry,
  tokens,
  gatewayUrl: () => gatewayUrl,
  prepareTools: (grant) => gateway.warm(grant),
  threads,
  router: { table: loadModels, available: availableModels, rateLimits: new RateLimits() },
});
const approvals = new Approvals({ timeoutMs: () => profile.get().approvalMinutes * 60_000 });
const gateway: Gateway = new Gateway({
  approvals,
  bots: registry,
  connectors,
  internal: internalTools({ harness, bots: registry, threads, schedules }),
  threads,
  catalog: userMcp,
  // The folder the files connector writes in and the shell connector starts in (config/mcp-servers.json).
  inspect: eachInspector(createShellInspector({ workspace: join(home, 'workspace') }), createLostNoteInspector({ folder: join(home, 'notebook') })),
  alwaysAsk: (server, tool) => (Object.hasOwn(userMcp.entries, server) ? (userMcp.entries[server]!.alwaysAsk ?? []).includes(tool) : false),
  connectorTimeoutMs: () => profile.get().toolMinutes * 60_000,
  emit: (event) => harness.emit(event),
});
await harness.recoverInterrupted();

// Requests sent to a bot at a set time. A scheduled turn is started like a
// person's message and waits for approval like any other.
/** The bot can be reached here: its own conversation, or a registered group it is in. */
const threadAccepts = (threadId: string, botId: string) => threadId === `dm-${botId}` || (threads.get(threadId)?.botIds.includes(botId) ?? false);
const runWatchers = new Set<(notice: ScheduleNotice) => void>();
const scheduler = new Scheduler({
  schedules,
  now: () => new Date(),
  send: (input) => harness.sendMessage(input),
  onTurnEnd: (listener) => watchTurnEnds((each) => bus.subscribe(each), listener),
  botExists: (botId) => registry.get(botId) !== null,
  threadAccepts,
  capPerDay: () => profile.get().scheduledRunsPerDay,
  notify: (notice) => {
    for (const watcher of runWatchers) watcher(notice);
  },
});
scheduler.start();

const app = createApp({
  harness,
  bus,
  registry,
  threads,
  drivers,
  mcpCatalog,
  token,
  allowedOrigins,
  approvals,
  listConnectorTools: (name) => connectors.listTools(name),
  userMcp: { servers: userMcp, shellToken, forget: (name) => connectors.recycle(name) },
  models: loadModels,
  modelsFile: join(home, 'models.yaml'),
  profile,
  version: await readFile(join(REPO_ROOT, 'package.json'), 'utf8').then(
    (text) => {
      const version: unknown = (JSON.parse(text) as { version?: unknown }).version;
      return typeof version === 'string' && version.length <= 40 ? version : null;
    },
    () => null,
  ),
  transfer: {
    export: () => exportOf({ bots: registry.list(), servers: userMcp.list(), now: new Date() }),
    preview: (file) => previewTransfer(file, { bots: registry.list(), servers: userMcp.list() }),
    importBots: (file) =>
      importBots(file, {
        existing: () => registry.list(),
        engines: () => ENGINE_MODELS,
        servers: () => [...userMcp.names()],
        create: (input) => registry.create(input),
        update: (id, input) => registry.update(id, input),
      }),
  },
  spending: async (since) => {
    const events = (await Promise.all((await store.listThreads()).map((id) => store.read(id)))).flat();
    return spendingOf(events, await loadModels(), since);
  },
  data: {
    summary: () => summarizeData({ home, store, live: liveThreadIds }),
    removeOrphans: () => removeOrphans({ store, live: liveThreadIds }),
  },
  exampleTeam: async () =>
    installTeam(await loadExampleTeam(join(REPO_ROOT, 'config/example-team.json')), { suffix: '', model: null }, {
      existing: () => registry.list(),
      create: (input) => registry.create(input),
    }),
  gateway: { gateway, tokens },
  schedules: {
    store: schedules,
    scheduler,
    cap: () => profile.get().scheduledRunsPerDay,
    refuses: (botId, threadId) => (registry.get(botId) === null ? 'botId' : threadAccepts(threadId, botId) ? null : 'threadId'),
    onRun: (listener) => {
      runWatchers.add(listener);
      return () => runWatchers.delete(listener);
    },
  },
});

// Loopback only: the core must never be reachable from another machine.
const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, (info) => {
  gatewayUrl = `http://127.0.0.1:${info.port}/mcp`;
  console.log(`TRAMA_LISTENING ${JSON.stringify({ port: info.port })}`);
  reportEngines();
}) as Server;

/**
 * One line per engine, after the core is already listening: with no terminal,
 * the log file is the only place that says why an engine is missing.
 */
function reportEngines(): void {
  const lookedFor: Record<string, string> = { claude: CLAUDE_COMMAND };
  for (const [id, driver] of Object.entries(drivers)) {
    void driver.probe().then(
      (probe) => {
        const where = lookedFor[id] ? ` (looked for ${lookedFor[id]})` : '';
        const state = !probe.installed ? `not installed${where}` : probe.loggedIn ? 'installed, logged in' : 'installed, not logged in';
        console.error(`trama core: engine ${id}: ${state}`);
      },
      (error: unknown) => console.error(`trama core: engine ${id}: could not be checked: ${error instanceof Error ? error.message : String(error)}`),
    );
  }
}

server.on('error', (error) => fail(`could not listen: ${error.message}`));

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;

  const force = setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS);
  force.unref();

  server.close();
  // Nothing new starts while the core stops.
  scheduler.stop();
  harness.cancelAll();
  // Wait for the cancelled turns to write their turn.failed before leaving.
  await harness.idle();
  // Engine processes run in their own groups: they are stopped here, or they would outlive us.
  await Promise.all(Object.values(drivers).map((driver) => driver.stop?.()));
  // So are the MCP servers the core started.
  await connectors.stop();
  // Open SSE streams would keep the process alive forever.
  server.closeAllConnections();
  process.exit(0);
}

// The shell keeps a pipe open to our stdin and never writes to it. If the
// shell dies in any way, even killed outright, the pipe closes and we leave
// too. Without this a crashed shell would leave the core running forever.
if (process.env.TRAMA_EXIT_WITH_PARENT === '1') {
  process.stdin.on('end', () => void shutdown());
  process.stdin.on('error', () => void shutdown());
  process.stdin.resume();
}

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
