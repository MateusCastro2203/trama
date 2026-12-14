// The gateway: every tool call of every bot passes through here.
//
// To an engine it is one MCP server. Behind it are the real MCP servers from
// the catalog (the "connectors") and the core's own tools. Because the call
// passes through the core, the core can decide what each bot sees, record
// what was asked and what came back, and hold a call for approval.
//
// This file has no HTTP in it: `http.ts` turns MCP requests into these calls.

import { randomUUID } from 'node:crypto';
import {
  makeEvent,
  TOOL_INPUT_MAX_CHARS,
  TOOL_PREVIEW_MAX_CHARS,
  type CanonicalEvent,
  type EventContext,
} from '../core/events.ts';
import type { ApprovalScript } from '../core/events.ts';
import type { Inspection, Inspector } from './shell-scripts.ts';
import { INTERNAL_ALWAYS_ASK, INTERNAL_TOOLS, isSensitive, type BotConfig, type BotSource, type InternalTool } from '../registry/registry.ts';
import type { Approvals, ApprovalVerdict } from './approvals.ts';
import type { TurnGrant } from './tokens.ts';

export type ToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> };
export type ToolOutcome = { text: string; isError: boolean };

/** The MCP servers behind the gateway. */
export type ConnectorPool = {
  listTools(server: string): Promise<ToolSpec[]>;
  callTool(server: string, tool: string, args: unknown, signal: AbortSignal): Promise<ToolOutcome>;
  /** Throws a server away, so the next call starts a new one. For a server that stopped answering. */
  recycle?(server: string): Promise<void>;
};

export type InternalToolHandler = {
  /** Built per turn: a description may depend on who is asking. */
  spec(grant: TurnGrant): Promise<ToolSpec>;
  run(grant: TurnGrant, args: unknown, signal: AbortSignal): Promise<ToolOutcome>;
  /** For a tool that asks first: why this call is refused before anybody is asked, or null. Asked again after the approval. */
  refuse?(grant: TurnGrant, args: unknown): Promise<string | null>;
};

/** Longest text handed back to the model from one call. */
const RESULT_MAX_CHARS = 100_000;
const DEFAULT_CONNECTOR_TIMEOUT_MS = 60_000;
/** Longest a turn waits for its connectors to start before the engine is launched anyway. */
const DEFAULT_WARM_TIMEOUT_MS = 12_000;
/** What an engine accepts as a tool name. */
const EXPOSED_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SEPARATOR = '__';

const UNKNOWN_TOOL: ToolOutcome = { text: 'unknown tool', isError: true };
const CANCELLED: ToolOutcome = { text: 'the call was cancelled', isError: true };
/** What the model is told when a sensitive call did not get its approval. */
const DENIED: Record<'user' | 'timeout' | 'cancelled', ToolOutcome> = {
  user: { text: 'the user denied this call', isError: true },
  timeout: { text: 'no one answered the approval request in time', isError: true },
  cancelled: CANCELLED,
};

/** What the model is told when a file the call would run is not the one the person approved. */
const CHANGED_SINCE_APPROVAL: ToolOutcome = {
  text: 'not run: a file this command would run changed since it was approved (changed, removed or added). Call again and the person will be shown the files as they are now.',
  isError: true,
};
/** A person approves what the card shows. A call cut to fit would be approved without its end. */
const TOO_LONG_FOR_CARD: ToolOutcome = {
  text: `refused: this call needs the person's approval and is too long to be shown whole (${TOOL_INPUT_MAX_CHARS} characters, as JSON). Do it in smaller parts.`,
  isError: true,
};
const pinOf = (scripts: ApprovalScript[]) => JSON.stringify(scripts.map((script) => [script.path, script.sha256]));
/** A look that fails is a refusal: when in doubt the call does not run. The reason could name a path, so it is not passed on. */
async function look(target: { inspect(args: unknown): Promise<Inspection> }, args: unknown): Promise<Inspection> {
  try {
    return await target.inspect(args);
  } catch {
    return { refuse: 'refused: what this command would run could not be checked' };
  }
}

type GatewayDeps = {
  bots: BotSource;
  connectors: ConnectorPool;
  internal: Record<InternalTool, InternalToolHandler>;
  /** The threads with several bots. */
  threads?: { get(id: string): { botIds: string[] } | null };
  /** Names of the servers in the catalog. */
  catalog: string[] | { has(name: string): boolean };
  /** Persists and publishes an event (the harness's emit). */
  emit(event: CanonicalEvent): Promise<void>;
  /** Whether the catalog says this tool of this server waits for approval whatever the bot's marks say. */
  alwaysAsk?: (server: string, tool: string) => boolean;
  /** Reads what a sensitive call would run, to show it on the card. Asked before the approval and again after it. */
  inspect?: Inspector;
  /** Where a sensitive call waits for a person. */
  approvals: Approvals;
  /** As a function it is read at each call: the person can change the limit. */
  connectorTimeoutMs?: number | (() => number);
  warmTimeoutMs?: number;
};

type ResolvedTool = {
  display: string;
  /** Decided when the call arrives: a later edit of the bot does not change a call already asked. */
  sensitive: boolean;
  run(args: unknown, signal: AbortSignal): Promise<ToolOutcome>;
  /** What the call would run. Internal tools have nothing to show. */
  inspect(args: unknown): Promise<Inspection>;
};

/**
 * Runs `work` until it answers, the caller gives up (`signal`) or the time
 * limit passes, whichever comes first. `work` gets its own signal, aborted in
 * the last two cases, so it can stop what it started.
 */
function limited(
  signal: AbortSignal,
  timeoutMs: number | null,
  work: (inner: AbortSignal) => Promise<ToolOutcome>,
  onTimeout: () => void = () => {},
): Promise<ToolOutcome> {
  return new Promise((resolve) => {
    const inner = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (outcome: ToolOutcome, abort: boolean) => {
      if (timer !== null) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (abort) inner.abort();
      resolve(outcome);
    };
    const onAbort = () => finish({ text: 'the call was cancelled', isError: true }, true);
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    if (timeoutMs !== null) {
      timer = setTimeout(() => {
        finish({ text: 'the tool did not answer in time', isError: true }, true);
        onTimeout();
      }, timeoutMs);
    }
    Promise.resolve()
      .then(() => work(inner.signal))
      .then(
        (outcome) => finish(outcome, false),
        (error: unknown) => finish({ text: messageOf(error), isError: true }, false),
      );
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class Gateway {
  private readonly bots: BotSource;
  private readonly connectors: ConnectorPool;
  private readonly internal: Record<InternalTool, InternalToolHandler>;
  private readonly threads: { get(id: string): { botIds: string[] } | null } | null;
  private readonly catalog: { has(name: string): boolean };
  private readonly alwaysAsk: (server: string, tool: string) => boolean;
  private readonly inspect: Inspector;
  private readonly emit: (event: CanonicalEvent) => Promise<void>;
  private readonly approvals: Approvals;
  private readonly connectorTimeoutMs: () => number;
  private readonly warmTimeoutMs: number;

  constructor(deps: GatewayDeps) {
    this.bots = deps.bots;
    this.connectors = deps.connectors;
    this.internal = deps.internal;
    this.threads = deps.threads ?? null;
    this.alwaysAsk = deps.alwaysAsk ?? (() => false);
    this.inspect = deps.inspect ?? (async () => ({ scripts: [] }));
    this.catalog = Array.isArray(deps.catalog) ? new Set(deps.catalog) : deps.catalog;
    this.emit = deps.emit;
    this.approvals = deps.approvals;
    const connectorLimit = deps.connectorTimeoutMs ?? DEFAULT_CONNECTOR_TIMEOUT_MS;
    this.connectorTimeoutMs = typeof connectorLimit === 'function' ? connectorLimit : () => connectorLimit;
    this.warmTimeoutMs = deps.warmTimeoutMs ?? DEFAULT_WARM_TIMEOUT_MS;
  }

  /**
   * What this turn's bot may use, read from its configuration right now. An
   * engine asks for this as soon as it starts, so this is also the moment the
   * bot's connectors are loaded.
   */
  async listTools(grant: TurnGrant): Promise<ToolSpec[]> {
    grant.reached = true;
    const bot = this.bots.get(grant.botId);
    if (!bot) return [];

    // A server the bot still names but the catalog lost is a connector that did not load.
    for (const server of bot.mcpServers) {
      if (!this.catalog.has(server)) await this.recordConnectFailure(grant, server, 'not in the catalog');
    }

    const tools: ToolSpec[] = [];
    const taken = new Set<string>();
    const servers = bot.mcpServers.filter((server) => this.catalog.has(server));
    const listed = await Promise.all(
      servers.map((server) =>
        this.connectors.listTools(server).then(
          (specs) => ({ server, specs, error: null }),
          (error: unknown) => ({ server, specs: [] as ToolSpec[], error: messageOf(error) }),
        ),
      ),
    );

    for (const { server, specs, error } of listed) {
      if (error !== null) {
        // A configured connector must never be missing in silence.
        console.error(`gateway: connector ${server} could not be loaded: ${error}`);
        await this.recordConnectFailure(grant, server, error);
        continue;
      }
      for (const spec of specs) {
        const name = `${server}${SEPARATOR}${spec.name}`;
        if (spec.name === '' || !EXPOSED_NAME_RE.test(name) || taken.has(name)) {
          console.error(`gateway: tool ${JSON.stringify(spec.name)} of ${server} is left out (invalid or repeated name)`);
          continue;
        }
        taken.add(name);
        tools.push({ name, description: spec.description, inputSchema: spec.inputSchema });
      }
    }

    for (const tool of this.internalToolsOf(bot, grant)) {
      if (!Object.hasOwn(this.internal, tool) || taken.has(tool)) continue;
      taken.add(tool);
      tools.push({ ...(await this.internal[tool].spec(grant)), name: tool });
    }
    return tools;
  }

  /**
   * Starts the bot's connectors before its engine is launched, so the engine's
   * first question ("which tools are there?") is answered at once. Records
   * nothing and never throws: a connector that fails is reported by listTools.
   */
  async warm(grant: TurnGrant): Promise<void> {
    const bot = this.bots.get(grant.botId);
    if (!bot) return;
    const servers = bot.mcpServers.filter((server) => this.catalog.has(server));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(servers.map((server) => this.connectors.listTools(server).catch(() => {}))),
      new Promise((resolve) => (timer = setTimeout(resolve, this.warmTimeoutMs))),
    ]);
    clearTimeout(timer);
  }

  /** Runs one tool for this turn's bot. Never throws: every failure is an error result the model can read. */
  async callTool(grant: TurnGrant, name: string, args: unknown, signal: AbortSignal): Promise<ToolOutcome> {
    grant.reached = true;
    const target = this.resolve(grant, name);
    if (target === null) return UNKNOWN_TOOL;
    // The call ends when the engine hangs up or when the turn is cancelled, whichever comes first.
    if (grant.signal.aborted) return CANCELLED;
    signal = AbortSignal.any([signal, grant.signal]);

    const ctx: EventContext = { threadId: grant.threadId, turnId: grant.turnId, botId: grant.botId };
    const toolId = randomUUID();
    let input = '{}';
    // Whether the card can show the call whole. A call that cannot be written out cannot be shown either.
    let fitsCard = false;
    try {
      const whole = JSON.stringify(args ?? {}) ?? '{}';
      fitsCard = whole.length <= TOOL_INPUT_MAX_CHARS;
      input = whole.slice(0, TOOL_INPUT_MAX_CHARS);
    } catch {
      // Arguments that cannot be shown are still passed to the tool as they came.
    }

    try {
      await this.emit(makeEvent('tool.requested', ctx, { toolId, name: target.display, input }));
    } catch (error) {
      // What is not recorded does not run.
      return { text: `the call could not be recorded: ${messageOf(error)}`, isError: true };
    }

    let outcome: ToolOutcome | null = null;
    if (target.sensitive && !fitsCard) outcome = TOO_LONG_FOR_CARD;
    else if (target.sensitive) {
      const shown = await look(target, args);
      if ('refuse' in shown) outcome = { text: shown.refuse, isError: true };
      else {
        outcome = await this.holdForApproval(grant, ctx, toolId, signal, shown.scripts);
        if (outcome === null) {
          // The person read `shown`. Minutes may have passed: what is there now must be the same, file by file.
          const now = await look(target, args);
          if ('refuse' in now) outcome = { text: now.refuse, isError: true };
          else if (pinOf(now.scripts) !== pinOf(shown.scripts)) outcome = CHANGED_SINCE_APPROVAL;
        }
      }
    }
    if (outcome === null) {
      try {
        outcome = await target.run(args, signal);
      } catch (error) {
        outcome = { text: messageOf(error), isError: true };
      }
    }
    outcome = { text: String(outcome.text ?? '').slice(0, RESULT_MAX_CHARS), isError: outcome.isError === true };

    try {
      await this.emit(
        makeEvent('tool.result', ctx, { toolId, ok: !outcome.isError, preview: outcome.text.slice(0, TOOL_PREVIEW_MAX_CHARS) }),
      );
    } catch (error) {
      console.error('gateway: could not record a tool result', error);
    }
    return outcome;
  }

  /**
   * The approval step. Returns null when the call may run, or what to answer
   * instead. When in doubt the call does not run: only an approval that was
   * written to the log lets it through.
   */
  private async holdForApproval(
    grant: TurnGrant,
    ctx: EventContext,
    toolId: string,
    signal: AbortSignal,
    scripts: ApprovalScript[],
  ): Promise<ToolOutcome | null> {
    let verdict: ApprovalVerdict;
    try {
      await this.emit(makeEvent('tool.approval_needed', ctx, scripts.length > 0 ? { toolId, scripts } : { toolId }));
      // A model may simply try again after a request went unanswered. Waiting the
      // full time for each try would hold the turn for as long as it keeps trying.
      verdict = grant.unattended ? 'timeout' : await this.approvals.wait({ threadId: ctx.threadId, toolId }, signal);
      if (verdict === 'timeout') grant.unattended = true;
    } catch (error) {
      return { text: `the approval request could not be recorded: ${messageOf(error)}`, isError: true };
    }

    if (verdict === 'approved') {
      try {
        await this.emit(makeEvent('tool.approved', ctx, { toolId }));
        return null;
      } catch (error) {
        return { text: `the approval could not be recorded: ${messageOf(error)}`, isError: true };
      }
    }

    const reason = verdict === 'denied' ? 'user' : verdict;
    try {
      await this.emit(makeEvent('tool.denied', ctx, { toolId, reason }));
    } catch (error) {
      console.error('gateway: could not record a denial', error);
    }
    return DENIED[reason];
  }

  /**
   * The internal tools of the bot in this turn. In a thread with several bots
   * every member can read the thread, ticked or not: a bot sees only its own
   * conversation, and without this it would answer blind.
   */
  private internalToolsOf(bot: BotConfig, grant: TurnGrant): InternalTool[] {
    const inGroup = this.threads?.get(grant.threadId)?.botIds.includes(bot.id) ?? false;
    return inGroup && !bot.internalTools.includes('read_thread') ? [...bot.internalTools, 'read_thread'] : bot.internalTools;
  }

  /** Finds the tool behind an exposed name, only if this turn's bot is allowed to use it. */
  private resolve(grant: TurnGrant, name: string): ResolvedTool | null {
    const bot = this.bots.get(grant.botId);
    if (!bot || typeof name !== 'string') return null;

    if ((INTERNAL_TOOLS as readonly string[]).includes(name)) {
      const tool = name as InternalTool;
      if (!this.internalToolsOf(bot, grant).includes(tool)) return null;
      // No time limit here: an internal tool such as delegate sets its own.
      return {
        display: tool,
        sensitive: isSensitive(bot, name) || INTERNAL_ALWAYS_ASK.includes(tool),
        run: (args, signal) => limited(signal, null, (inner) => this.internal[tool].run(grant, args, inner)),
        inspect: async (args) => {
          const refused = (await this.internal[tool].refuse?.(grant, args)) ?? null;
          return refused === null ? { scripts: [] } : { refuse: refused };
        },
      };
    }

    const cut = name.indexOf(SEPARATOR);
    if (cut <= 0) return null;
    const server = name.slice(0, cut);
    const tool = name.slice(cut + SEPARATOR.length);
    if (tool === '' || !bot.mcpServers.includes(server) || !this.catalog.has(server)) return null;
    return {
      display: `${server} · ${tool}`,
      sensitive: isSensitive(bot, name) || this.alwaysAsk(server, tool),
      inspect: (args) => this.inspect(server, tool, args),
      run: (args, signal) =>
        limited(
          signal,
          this.connectorTimeoutMs(),
          (inner) => this.connectors.callTool(server, tool, args, inner),
          // A server that stopped answering would cost every later call the full wait.
          () => void this.connectors.recycle?.(server).catch(() => {}),
        ),
    };
  }

  private async recordConnectFailure(grant: TurnGrant, server: string, error: string): Promise<void> {
    const ctx: EventContext = { threadId: grant.threadId, turnId: grant.turnId, botId: grant.botId };
    const toolId = randomUUID();
    try {
      await this.emit(makeEvent('tool.requested', ctx, { toolId, name: `${server} · connect`, input: '{}' }));
      await this.emit(makeEvent('tool.result', ctx, { toolId, ok: false, preview: error.slice(0, TOOL_PREVIEW_MAX_CHARS) }));
    } catch (emitError) {
      console.error('gateway: could not record a connector failure', emitError);
    }
  }
}
