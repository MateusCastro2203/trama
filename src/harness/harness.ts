// Harness: owns every turn.
// A bot is configuration; a turn is a running process. The harness takes what
// a driver emits, stamps it with thread/turn/bot, persists it, and only then
// publishes it. Nothing else in the system starts or stops an engine.

import { GROUP_PREFIX, UnknownThreadError, type ThreadConfig } from '../registry/threads.ts';
import { resolveAddressee } from './address.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { EventBus } from '../core/bus.ts';
import {
  makeEvent,
  parseEvent,
  TASK_MAX_CHARS,
  THREAD_ID_RE,
  type CanonicalEvent,
  type EventContext,
  type EventData,
  POST_MAX_CHARS,
} from '../core/events.ts';
import { foldThread } from '../core/fold.ts';
import { InvalidThreadIdError, type ThreadStore } from '../core/store.ts';
import { RateLimitError, type Driver, type DriverOutput } from '../drivers/driver.ts';
import { TurnTokens, type TurnGrant } from '../gateway/tokens.ts';
import { composeInstructions, type ProfileData } from '../registry/profile.ts';
import { AUTO_MODEL, UnknownBotError, type BotConfig, type BotSource } from '../registry/registry.ts';
import { CLASSIFIER_INSTRUCTIONS, classifyByRules, parseClassifierAnswer, type Classification } from '../router/classify.ts';
import type { ModelTable } from '../router/models.ts';
import { chooseModel, type Available, type RateLimits } from '../router/router.ts';

export { UnknownBotError, type BotConfig, type BotSource };

type ToolFields = 'mcpServers' | 'internalTools' | 'sensitiveTools' | 'allowedEngines';

/** A fixed list of bots, for tests and simple setups. The tool lists may be left out. */
export function fixedBots(bots: (Omit<BotConfig, ToolFields> & Partial<Pick<BotConfig, ToolFields>>)[]): BotSource {
  const full = bots.map((bot) => ({
    ...bot,
    mcpServers: bot.mcpServers ?? [],
    internalTools: bot.internalTools ?? [],
    sensitiveTools: bot.sensitiveTools ?? [],
    allowedEngines: bot.allowedEngines ?? [],
  }));
  return { list: () => full, get: (id) => full.find((bot) => bot.id === id) ?? null };
}

/** The bot exists, but the engine or model it is configured with is not available here. */
export class EngineUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EngineUnavailableError';
  }
}

/** What the harness needs to know about threads with several bots. */
export type ThreadSource = { get(id: string): ThreadConfig | null };

/** Put in front of a message when others spoke in the thread since the bot's last turn. */
export const UNSEEN_NOTE = 'Others spoke in this conversation since your last turn. Call read_thread to read them.';
export const MAX_POSTS_PER_TURN = 10;
/** What a bot is told in front of a request that a schedule sent. */
export const scheduleLine = (name: string) => `This request was sent by the schedule "${name}", not typed by the person just now.`;

export class UnknownAddresseeError extends Error {
  constructor() {
    super('the message names a bot that is not in this thread');
    this.name = 'UnknownAddresseeError';
  }
}
export class EmptyMessageError extends Error {
  constructor() {
    super('the message has no text');
    this.name = 'EmptyMessageError';
  }
}
export class BotNotInThreadError extends Error {
  constructor(botId: string) {
    super(`${botId} is not in this thread`);
    this.name = 'BotNotInThreadError';
  }
}
export class ThreadHasNoBotsError extends Error {
  constructor(threadId: string) {
    super(`thread ${threadId} has no bots`);
    this.name = 'ThreadHasNoBotsError';
  }
}
export class PostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PostError';
  }
}

export class TurnActiveError extends Error {
  constructor(threadId: string) {
    super(`thread ${threadId} already has an active turn`);
    this.name = 'TurnActiveError';
  }
}

/** A delegation that was refused or did not produce an answer. The message is written for the model to read. */
export class DelegationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DelegationError';
  }
}

/** Refused because of the depth or the number of child turns. */
export class DelegationLimitError extends DelegationError {
  constructor(message: string) {
    super(message);
    this.name = 'DelegationLimitError';
  }
}

export type DelegationLimits = {
  /** How deep delegation goes: 2 means root, child, grandchild. */
  maxDepth: number;
  /** Child turns one request may start, counting every level. */
  maxChildren: number;
  childTimeoutMs: number;
};

const DEFAULT_LIMITS: DelegationLimits = { maxDepth: 2, maxChildren: 8, childTimeoutMs: 10 * 60_000 };

/** An engine and one of its models, with the driver that runs it. */
type Target = { engine: string; model: string; driver: Driver };
type TurnRequest = {
  /** Put in front of the prompt the engine gets. Kept apart so the router classifies only what the person wrote. */
  notice?: string;
  /** Null for a bot in `auto`: the router picks the target when the turn runs. */
  target: Target | null;
  allowedEngines: string[];
  prompt: string;
  systemPrompt: string;
  hasTools: boolean;
};
type Classified = Pick<EventData['route.decided'], 'classifiedBy' | 'classifier'> & { classification: Classification };

/** What the router needs from outside. All three are read again at every turn. */
export type RouterDeps = {
  table(): Promise<ModelTable>;
  /** The models each engine offers right now; an engine that is not installed or logged in is absent. */
  available(): Promise<Available>;
  rateLimits: RateLimits;
};

/** Used when neither the rules nor a model could say what kind of task this is. */
const DEFAULT_CLASSIFICATION: Classification = { taskType: 'conversation', difficulty: 'medium' };
const CLASSIFY_TIMEOUT_MS = 20_000;
const NO_PROFILE = { name: '', about: '', rules: '' };
export const NO_MODEL_AFTER_LIMIT = 'the model hit its rate limit and no other model is available';
/** How much of a message the classifier model reads. */
const CLASSIFY_PROMPT_CHARS = 4_000;
const SUMMARY_MESSAGES = 20;
const SUMMARY_MESSAGE_CHARS = 2_000;
const SUMMARY_CHARS = 8_000;
type TurnScope = { rootTurnId: string; depth: number; child: boolean; scheduleId?: string };
type TurnOutcome = { ok: true; text: string } | { ok: false; cancelled: boolean; message: string };

type ActiveTurn = {
  threadId: string;
  botId: string;
  controller: AbortController;
  /** Settles when the turn is over. Never rejects. */
  finished: Promise<void>;
};

type HarnessDeps = {
  bus: EventBus;
  store: ThreadStore;
  drivers: Record<string, Driver>;
  bots: BotSource;
  /** Shared with the gateway, which uses the token to know which turn is calling. */
  tokens?: TurnTokens;
  /** Where the gateway listens; null while it is not up (then turns get no tools). */
  gatewayUrl?: () => string | null;
  /** Starts the bot's connectors; awaited before the engine is launched. */
  prepareTools?: (grant: TurnGrant) => Promise<void>;
  limits?: Partial<DelegationLimits>;
  /** Picks the model for bots in `auto`. Without it such a bot cannot run. */
  router?: RouterDeps;
  classifyTimeoutMs?: number;
  /** What the person says about themselves and asks of every bot; read at each turn and added to the bot's instructions. */
  profile?: () => Pick<ProfileData, 'name' | 'about' | 'rules'>;
  /** The threads with several bots. Without it every thread is a conversation with the bot the client names. */
  threads?: ThreadSource;
};

function abortError(): Error {
  const error = new Error('the turn was cancelled');
  error.name = 'AbortError';
  return error;
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class Harness {
  private readonly bus: EventBus;
  private readonly store: ThreadStore;
  private readonly drivers: Record<string, Driver>;
  private readonly bots: BotSource;
  private readonly tokens: TurnTokens;
  private readonly gatewayUrl: () => string | null;
  private readonly prepareTools: (grant: TurnGrant) => Promise<void>;
  private readonly limits: DelegationLimits;
  /** Root turn id -> how many child turns it has started so far. Present only while the root runs. */
  private readonly roots = new Map<string, number>();
  /** threadId -> its root turn. A thread runs at most one root turn at a time. */
  private readonly activeByThread = new Map<string, { turnId: string; botId: string }>();
  /** Every running turn, root or child. */
  private readonly turns = new Map<string, ActiveTurn>();
  /** Last engine session per thread + bot + engine. Filled from disk once per thread, then kept current by emit. */
  private readonly sessions = new Map<string, { sessionRef: string; instructionsHash: string | null }>();
  private readonly sessionsLoaded = new Set<string>();
  /** The engine of the last root turn per thread + bot. A different one next time means the session cannot continue. */
  private readonly lastEngine = new Map<string, string>();
  /** Turns that have asked for a tool. Such a turn is never redone on another model. */
  private readonly toolTurns = new Set<string>();
  private readonly router: RouterDeps | null;
  private readonly threads: ThreadSource | null;
  /** How many notes each running turn has posted to its thread. */
  private readonly posts = new Map<string, number>();
  private readonly classifyTimeoutMs: number;
  private readonly profile: () => Pick<ProfileData, 'name' | 'about' | 'rules'>;

  constructor(deps: HarnessDeps) {
    this.bus = deps.bus;
    this.store = deps.store;
    this.drivers = deps.drivers;
    this.bots = deps.bots;
    this.tokens = deps.tokens ?? new TurnTokens();
    this.gatewayUrl = deps.gatewayUrl ?? (() => null);
    this.prepareTools = deps.prepareTools ?? (async () => {});
    this.limits = { ...DEFAULT_LIMITS, ...deps.limits };
    this.router = deps.router ?? null;
    this.threads = deps.threads ?? null;
    this.classifyTimeoutMs = deps.classifyTimeoutMs ?? CLASSIFY_TIMEOUT_MS;
    this.profile = deps.profile ?? (() => NO_PROFILE);
  }

  listBots(): BotConfig[] {
    return this.bots.list();
  }

  /** True while this bot has a turn running. Editing or deleting it then would pull the rug from under the turn. */
  isBotBusy(botId: string): boolean {
    // activeByThread, not turns: a thread is reserved as soon as a message is
    // accepted, a moment before the turn itself is registered.
    for (const active of this.activeByThread.values()) if (active.botId === botId) return true;
    // A bot doing a task another bot delegated is busy too.
    for (const turn of this.turns.values()) if (turn.botId === botId) return true;
    return false;
  }

  history(threadId: string): Promise<CanonicalEvent[]> {
    return this.store.read(threadId);
  }

  /**
   * Records the user message, starts the turn and returns. The rest of the
   * turn runs in the background; follow it through the bus.
   */
  async sendMessage(input: { threadId: string; botId?: string; text: string; schedule?: { id: string; name: string } }): Promise<{ turnId: string; botId: string }> {
    const { threadId } = input;
    if (typeof threadId !== 'string' || !THREAD_ID_RE.test(threadId)) {
      throw new InvalidThreadIdError(threadId);
    }

    // A thread with several bots: the message goes to one of them. Everything
    // here is decided before the first await, so a refused message leaves nothing behind.
    const thread = this.threads?.get(threadId) ?? null;
    let botId: string;
    let text: string;
    if (thread) {
      if (thread.botIds.length === 0 || thread.defaultBotId === null) throw new ThreadHasNoBotsError(threadId);
      // A schedule names its bot. Its text is a request, never read for a mention.
      if (input.schedule !== undefined && input.botId === undefined) throw new UnknownAddresseeError();
      if (input.botId !== undefined) {
        if (!thread.botIds.includes(input.botId)) throw new BotNotInThreadError(input.botId);
        if (typeof input.text !== 'string' || input.text.trim() === '') throw new EmptyMessageError();
        botId = input.botId;
        text = input.schedule === undefined ? input.text.trim() : input.text;
      } else {
        const members = thread.botIds.flatMap((id) => this.bots.get(id) ?? []);
        const addressed = resolveAddressee(String(input.text), members, thread.defaultBotId);
        if ('error' in addressed) throw addressed.error === 'empty_message' ? new EmptyMessageError() : new UnknownAddresseeError();
        botId = addressed.botId;
        text = addressed.text;
      }
    } else {
      // A group id nobody registered is a thread that was removed, not a new conversation.
      if (this.threads && threadId.startsWith(GROUP_PREFIX)) throw new UnknownThreadError(threadId);
      if (input.botId === undefined) throw new UnknownAddresseeError();
      botId = input.botId;
      text = input.text;
    }

    // Read at the start of every turn, so an edit applies from the next message on.
    const bot = this.bots.get(botId);
    if (!bot) throw new UnknownBotError(`unknown bot: ${botId}`);

    const target = this.targetOf(bot);

    // Reserve the thread before the first await. Two sendMessage calls made in
    // the same tick would otherwise both pass this check and start two turns.
    if (this.activeByThread.has(threadId)) throw new TurnActiveError(threadId);
    const turnId = randomUUID();
    this.activeByThread.set(threadId, { turnId, botId });
    this.roots.set(turnId, 0);

    const ctx: EventContext = { threadId, turnId, botId };
    let notice: string | undefined;
    try {
      // A bot sees only its own conversation. What it is told is that there is something to read.
      if (thread && (await this.othersSpoke(threadId, botId))) notice = UNSEEN_NOTE;
      if (input.schedule !== undefined) notice = [...(notice === undefined ? [] : [notice]), scheduleLine(input.schedule.name)].join('\n\n');
      // The event keeps what the person typed, mention included.
      await this.emit(makeEvent('user.message', { threadId, turnId: null, botId: null }, { text: input.text, to: botId, ...(input.schedule === undefined ? {} : { schedule: input.schedule }) }));
      await this.emit(makeEvent('turn.started', ctx, { ...startedAs(target), ...(input.schedule === undefined ? {} : { scheduleId: input.schedule.id }) }));
    } catch (error) {
      this.activeByThread.delete(threadId);
      this.roots.delete(turnId);
      throw error;
    }

    const controller = new AbortController();
    const finished = this.execute(
      { threadId, turnId, botId },
      controller,
      { ...requestFor(bot, target, text, thread !== null, this.profile()), ...(notice === undefined ? {} : { notice }) },
      { rootTurnId: turnId, depth: 0, child: false, ...(input.schedule === undefined ? {} : { scheduleId: input.schedule.id }) },
    ).then(() => undefined);
    this.turns.set(turnId, { threadId, botId, controller, finished });

    return { turnId, botId };
  }

  /**
   * Runs a task for another bot inside the request that `parent` belongs to,
   * and resolves with that bot's final answer.
   *
   * The child is a normal turn in the same thread, with three differences: it
   * has no user message (the task is its prompt), it always starts a fresh
   * engine session (it sees only the task, not the conversation), and it ends
   * when its parent ends. Rejects with a DelegationError when it is refused,
   * fails or is cancelled.
   */
  async runChildTurn(parent: TurnGrant, input: { botId: string; task: string }, signal?: AbortSignal): Promise<string> {
    const { botId, task } = input;
    if (typeof task !== 'string' || task.trim() === '' || task.length > TASK_MAX_CHARS) {
      throw new DelegationError(`task must be 1 to ${TASK_MAX_CHARS} characters`);
    }
    if (typeof botId !== 'string' || botId === parent.botId) throw new DelegationError('a bot cannot delegate to itself');
    const bot = this.bots.get(botId);
    if (!bot) throw new UnknownBotError(`unknown bot: ${botId}`);
    const target = this.targetOf(bot);

    if (parent.signal.aborted || signal?.aborted) throw new DelegationError('the turn that asked was cancelled');
    const used = this.roots.get(parent.rootTurnId);
    if (used === undefined || !this.turns.has(parent.turnId)) throw new DelegationError('the turn that asked is over');
    const depth = parent.depth + 1;
    if (depth > this.limits.maxDepth) {
      throw new DelegationLimitError(`delegation is limited to ${this.limits.maxDepth} levels`);
    }
    if (used >= this.limits.maxChildren) {
      throw new DelegationLimitError(`one request can delegate at most ${this.limits.maxChildren} times`);
    }
    // Counted before the first await: two delegations asked at once cannot both take the last slot.
    this.roots.set(parent.rootTurnId, used + 1);

    const turnId = randomUUID();
    const ctx = { threadId: parent.threadId, turnId, botId };
    const controller = new AbortController();
    let timedOut = false;
    const stop = () => controller.abort();
    parent.signal.addEventListener('abort', stop, { once: true });
    signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.limits.childTimeoutMs);

    let markFinished = () => {};
    const finished = new Promise<void>((resolve) => (markFinished = resolve));
    this.turns.set(turnId, { threadId: parent.threadId, botId, controller, finished });
    try {
      await this.emit(makeEvent('turn.started', ctx, { ...startedAs(target), parentTurnId: parent.turnId, task }));
      const outcome = await this.execute(
        ctx,
        controller,
        requestFor(bot, target, task, this.isGroupMember(parent.threadId, botId), this.profile()),
        { rootTurnId: parent.rootTurnId, depth, child: true, ...(parent.scheduleId === undefined ? {} : { scheduleId: parent.scheduleId }) },
        () => (timedOut ? 'the delegated task took too long' : null),
      );
      if (outcome.ok) return outcome.text;
      throw new DelegationError(
        outcome.cancelled ? 'the delegated task was cancelled' : `the delegated task failed: ${outcome.message}`,
      );
    } finally {
      clearTimeout(timer);
      parent.signal.removeEventListener('abort', stop);
      signal?.removeEventListener('abort', stop);
      this.turns.delete(turnId);
      markFinished();
    }
  }

  /**
   * What the bot runs on: null for a bot in `auto`, whose model is picked when
   * the turn runs. A fixed bot may point to an engine this machine does not have.
   */
  private targetOf(bot: BotConfig): Target | null {
    const target = bot.model === AUTO_MODEL ? null : this.resolve(bot.model);
    if (bot.model === AUTO_MODEL ? this.router === null : target === null) {
      throw new EngineUnavailableError(`bot ${bot.id} points to an engine that is not available: ${bot.model}`);
    }
    return target;
  }

  /** Splits "engine/model" and finds the driver. */
  private resolve(name: string): Target | null {
    const separator = name.indexOf('/');
    const engine = name.slice(0, separator);
    const model = name.slice(separator + 1);
    const driver = separator > 0 && Object.hasOwn(this.drivers, engine) ? this.drivers[engine] : undefined;
    return driver && model !== '' ? { engine, model, driver } : null;
  }

  /**
   * Says what kind of task a message is. The rules answer at once and for
   * free. When they do not decide, the cheapest model the bot may use is asked,
   * in a call of its own: no tools, no session, nothing of it in the
   * conversation. If that fails in any way, a middle-of-the-road default
   * applies: classifying must never be the reason a turn fails.
   */
  private async classify(request: TurnRequest, signal: AbortSignal): Promise<Classified> {
    const byRules = classifyByRules(request.prompt, request.hasTools);
    if (byRules !== null) return { classification: byRules, classifiedBy: 'rules' };

    const fallback: Classified = { classification: DEFAULT_CLASSIFICATION, classifiedBy: 'default' };
    const router = this.router!;
    let asked: string | null = null;
    try {
      const { candidates } = chooseModel({
        table: await router.table(),
        classification: DEFAULT_CLASSIFICATION,
        available: await router.available(),
        allowedEngines: request.allowedEngines,
        rateLimited: router.rateLimits.current(),
      });
      const usable = candidates.filter((c) => c.status === 'eligible' || c.status === 'below_minimum');
      if (usable.length === 0) return fallback;
      asked = usable.reduce((a, b) => (b.costWeight < a.costWeight ? b : a)).model;
      const target = this.resolve(asked);
      if (target === null) return fallback;

      let streamed = '';
      let final: string | null = null;
      let usage = { inputTokens: 0, outputTokens: 0 };
      const outputs = target.driver.runTurn({
        prompt: `Message to classify:\n<<<\n${request.prompt.slice(0, CLASSIFY_PROMPT_CHARS)}\n>>>`,
        model: target.model,
        systemPrompt: CLASSIFIER_INSTRUCTIONS,
        mcpEndpoint: null,
        sessionRef: null,
        signal: AbortSignal.any([signal, AbortSignal.timeout(this.classifyTimeoutMs)]),
      });
      for await (const output of outputs) {
        if (output.type === 'text.delta') streamed += output.data.text;
        if (output.type === 'text.done') final = output.data.text;
        if (output.type === 'turn.usage') usage = output.data;
      }
      const classification = parseClassifierAnswer(final ?? streamed);
      if (classification === null) return fallback;
      return { classification, classifiedBy: 'model', classifier: { model: asked, ...usage } };
    } catch (error) {
      if (signal.aborted) throw abortError();
      if (error instanceof RateLimitError && asked !== null) router.rateLimits.mark(asked);
      return fallback;
    }
  }

  /** Picks the model for this turn and records the decision before anything runs on it. */
  private async decideRoute(ctx: EventContext, request: TurnRequest, classified: Classified, limited: string | null): Promise<Target> {
    const retry = limited !== null;
    const router = this.router!;
    const { candidates, chosen, reason } = chooseModel({
      table: await router.table(),
      classification: classified.classification,
      available: await router.available(),
      allowedEngines: request.allowedEngines,
      rateLimited: router.rateLimits.current(),
    });
    const target = chosen === null ? null : this.resolve(chosen);
    if (chosen === null || target === null || reason === 'none') {
      // What the engine said goes along: if it was not really about quota, this is where it shows.
      throw new Error(retry ? `${NO_MODEL_AFTER_LIMIT}: ${limited}` : 'no model is available for this bot');
    }
    await this.emit(
      makeEvent('route.decided', ctx, {
        ...classified.classification,
        classifiedBy: classified.classifiedBy,
        ...(classified.classifier ? { classifier: classified.classifier } : {}),
        candidates,
        chosen,
        reason: retry ? 'retry_after_rate_limit' : reason,
      }),
    );
    return target;
  }

  /**
   * The message with what was said before it in front. An engine that was not
   * in the conversation has no session to continue, so the conversation is
   * handed to it as text, built from the events.
   */
  private async withSummary(ctx: { threadId: string; turnId: string; botId: string }, prompt: string): Promise<string> {
    const { messages } = foldThread(ctx.threadId, await this.store.read(ctx.threadId));
    const current = messages.findIndex((m) => m.id === ctx.turnId);
    const before = (current === -1 ? messages : messages.slice(0, current)).filter(
      // In a thread with several bots, only what was said to this bot. A message recorded before threads had several bots names nobody.
      (m) => (m.role === 'user' && (m.to === null || m.to === ctx.botId)) || (m.botId === ctx.botId && m.parentTurnId === null && m.text !== ''),
    );
    // The last user message before this turn is the prompt itself.
    if (before.at(-1)?.role === 'user') before.pop();
    const lines = before
      .slice(-SUMMARY_MESSAGES)
      .map((m) => `${m.role === 'user' ? 'User' : 'You'}: ${m.text.slice(0, SUMMARY_MESSAGE_CHARS)}`);
    while (lines.length > 0 && lines.join('\n').length > SUMMARY_CHARS) lines.shift();
    if (lines.length === 0) return prompt;
    return `Earlier in this conversation:\n${lines.join('\n')}\n\nThe user now says:\n${prompt}`;
  }

  /** Asks a running turn to stop. Returns false if it does not exist or already ended. */
  cancelTurn(turnId: string): boolean {
    const turn = this.turns.get(turnId);
    if (!turn) return false;
    turn.controller.abort();
    return true;
  }

  /**
   * Run once at startup. If the previous run died mid-turn, the history ends
   * without turn.completed or turn.failed and the window would show that
   * message streaming forever. This appends the missing ending.
   * Returns how many turns were closed.
   */
  async recoverInterrupted(): Promise<number> {
    let recovered = 0;
    for (const threadId of await this.store.listThreads()) {
      if (this.activeByThread.has(threadId)) continue;
      const state = foldThread(threadId, await this.store.read(threadId));
      // Children first, the root last: each ending then applies to a turn still open.
      const open = state.messages.filter((m) => m.role === 'bot' && m.status === 'streaming').reverse();
      for (const message of open) {
        await this.emit(
          makeEvent('turn.failed', { threadId, turnId: message.id, botId: message.botId }, {
            code: 'driver_error',
            message: 'the core stopped before this turn finished',
          }),
        );
        recovered += 1;
      }
    }
    return recovered;
  }

  /** True while a root turn runs in this thread. */
  isThreadBusy(threadId: string): boolean {
    return this.activeByThread.has(threadId);
  }

  /** True when the thread is registered as one with several bots and this bot is in it. */
  isGroupMember(threadId: string, botId: string): boolean {
    return this.threads?.get(threadId)?.botIds.includes(botId) ?? false;
  }

  /** Whether somebody else was written to, or answered, in this thread since this bot's last turn in it. */
  private async othersSpoke(threadId: string, botId: string): Promise<boolean> {
    const { messages } = foldThread(threadId, await this.store.read(threadId));
    const last = messages.findLastIndex((m) => m.role === 'bot' && m.botId === botId && m.parentTurnId === null);
    return messages
      .slice(last + 1)
      .some((m) => (m.role === 'user' ? m.to !== null && m.to !== botId : m.botId !== botId && m.parentTurnId === null && m.status === 'done'));
  }

  /**
   * A note a bot leaves in the thread in the middle of its turn. It is shown
   * to the person and read by whoever calls read_thread; it starts no turn.
   */
  async postToThread(grant: TurnGrant, text: unknown): Promise<void> {
    if (grant.signal.aborted || !this.turns.has(grant.turnId)) throw new PostError('the turn has ended');
    const note = typeof text === 'string' ? text.trim() : '';
    if (note === '' || note.length > POST_MAX_CHARS) throw new PostError(`a note must have between 1 and ${POST_MAX_CHARS} characters`);
    const posted = this.posts.get(grant.turnId) ?? 0;
    if (posted >= MAX_POSTS_PER_TURN) throw new PostError(`a turn can post at most ${MAX_POSTS_PER_TURN} notes`);
    // Counted before the await: two notes asked at once cannot both take the last slot.
    this.posts.set(grant.turnId, posted + 1);
    await this.emit(makeEvent('bot.posted', { threadId: grant.threadId, turnId: grant.turnId, botId: grant.botId }, { text: note }));
  }

  /** Asks every running turn to stop. Used when the core shuts down. */
  cancelAll(): void {
    for (const turn of this.turns.values()) turn.controller.abort();
  }

  /** Resolves once no turn is running. */
  async idle(): Promise<void> {
    while (this.turns.size > 0) {
      await Promise.all([...this.turns.values()].map((turn) => turn.finished));
    }
  }

  /**
   * The engine's own conversation id from an earlier turn of this bot in this
   * thread, so the engine continues where it left off. It lives in the event
   * history, which is why it survives a restart. A session belongs to one
   * engine: if the bot moved to another engine, it starts fresh.
   *
   * It also belongs to one set of instructions. Measured on the claude CLI: a
   * resumed session keeps the system prompt it was created with and ignores a
   * new one. So after the instructions are edited, the bot starts a new
   * session; otherwise the edit would silently do nothing.
   */
  private async lastSessionRef(ctx: EventContext, engine: string, instructionsHash: string): Promise<string | null> {
    await this.loadThread(ctx.threadId);
    const session = this.sessions.get(sessionKey(ctx.threadId, ctx.botId, engine));
    return session && session.instructionsHash === instructionsHash ? session.sessionRef : null;
  }

  /** Reads from disk what earlier turns of a thread left behind: engine sessions, and the engine each bot last ran on. */
  private async loadThread(threadId: string): Promise<void> {
    if (this.sessionsLoaded.has(threadId)) return;
    // The file holds one line per text chunk, so it is read once per thread
    // and not before every turn.
    const children = new Set<string>();
    for (const event of await this.store.read(threadId)) {
      this.rememberSession(event);
      if (event.botId === null || event.turnId === null) continue;
      // A delegated task never continues a session, so it says nothing about the bot's conversation.
      if (event.type === 'turn.started' && event.data.parentTurnId != null) children.add(event.turnId);
      else if (event.type === 'turn.started' && event.data.engine !== AUTO_MODEL) {
        this.lastEngine.set(botKey(threadId, event.botId), event.data.engine);
      } else if (event.type === 'route.decided' && !children.has(event.turnId)) {
        this.lastEngine.set(botKey(threadId, event.botId), event.data.chosen.slice(0, event.data.chosen.indexOf('/')));
      }
    }
    this.sessionsLoaded.add(threadId);
  }

  private rememberSession(event: CanonicalEvent): void {
    if (event.type !== 'session.ref') return;
    this.sessions.set(sessionKey(event.threadId, event.botId, event.data.engine), {
      sessionRef: event.data.sessionRef,
      instructionsHash: event.data.instructionsHash ?? null,
    });
  }

  /**
   * Persist first, publish second: what a subscriber saw live is exactly what a replay returns.
   * Public because the gateway records tool calls through here too.
   */
  async emit(event: CanonicalEvent): Promise<void> {
    // The store validates when it reads. Validating here too means an event a
    // replay would drop is never written or shown in the first place.
    try {
      parseEvent(event);
    } catch {
      throw new Error(`driver emitted an invalid ${event.type} event`);
    }
    await this.store.append(event);
    this.rememberSession(event);
    if (event.type === 'tool.requested' && event.turnId !== null && this.turns.has(event.turnId)) this.toolTurns.add(event.turnId);
    this.bus.publish(event);
  }

  /**
   * Runs one turn, root or child, from the driver's first output to the
   * turn.completed or turn.failed that ends it. Never rejects.
   */
  private async execute(
    ctx: { threadId: string; turnId: string; botId: string },
    controller: AbortController,
    request: TurnRequest,
    scope: TurnScope,
    /** Why the turn was stopped, when it was not a plain cancel. */
    stopReason: () => string | null = () => null,
  ): Promise<TurnOutcome> {
    const { hasTools: botHasTools, prompt, systemPrompt } = request;
    const instructionsHash = hashInstructions(systemPrompt);
    const grant: TurnGrant = {
      threadId: ctx.threadId,
      turnId: ctx.turnId,
      botId: ctx.botId,
      rootTurnId: scope.rootTurnId,
      depth: scope.depth,
      signal: controller.signal,
      ...(scope.scheduleId === undefined ? {} : { scheduleId: scope.scheduleId }),
    };
    // The token lives exactly as long as the turn: issued here, revoked in the finally below.
    const token = this.tokens.issue(grant);
    const url = this.gatewayUrl();
    /**
     * A bot's configured tools must never be missing in silence. If the engine
     * went through the whole turn without once reaching the gateway, it ran
     * without them, and the conversation says so.
     */
    const recordUnreached = async () => {
      if (!botHasTools || grant.reached) return;
      const toolId = randomUUID();
      const preview = url === null ? 'the gateway is not running' : 'the engine did not load the tools of this bot';
      try {
        await this.emit(makeEvent('tool.requested', ctx, { toolId, name: 'gateway · connect', input: '{}' }));
        await this.emit(makeEvent('tool.result', ctx, { toolId, ok: false, preview }));
      } catch (error) {
        console.error('harness: could not record that the tools were not loaded', error);
      }
    };
    let streamed = '';
    let final: string | null = null;
    try {
      // Connectors start before the engine does, so its first request for the tool list is answered at once.
      if (url !== null) await this.prepareTools(grant).catch((error) => console.error('harness: could not prepare tools', error));
      const runOn = async ({ engine, model, driver }: Target) => {
        // A child sees only its task: it never continues an earlier session.
        let sessionRef: string | null = null;
        let turnPrompt = prompt;
        if (!scope.child) {
          const key = botKey(ctx.threadId, ctx.botId);
          const last = this.lastEngine.get(key);
          // The router moved the bot to another engine: that engine was not in
          // the conversation, and any session it has from before missed part of it.
          if (request.target === null && last !== undefined && last !== engine) turnPrompt = await this.withSummary(ctx, prompt);
          else sessionRef = await this.lastSessionRef(ctx, engine, instructionsHash);
          this.lastEngine.set(key, engine);
        }
        if (request.notice !== undefined) turnPrompt = `${request.notice}\n\n${turnPrompt}`;
        const outputs = driver.runTurn({
          prompt: turnPrompt,
          model,
          systemPrompt,
          mcpEndpoint: url === null ? null : { url, token },
          sessionRef,
          signal: controller.signal,
        });
        for await (const output of outputs) {
          // A cancelled turn records nothing more, even if the driver keeps talking.
          if (controller.signal.aborted) throw abortError();
          if (output.type === 'text.delta') streamed += output.data.text;
          if (output.type === 'text.done') final = output.data.text;
          // Nor is a child's session remembered: the next task starts fresh too.
          if (scope.child && output.type === 'session.ref') continue;
          await this.emit(stamp(output, ctx, engine, instructionsHash));
        }
      };

      // Before this turn records its own route: what is on disk now is what earlier turns left.
      if (!scope.child) await this.loadThread(ctx.threadId);
      let classified: Classified | null = null;
      /** What the engine said when the last model tried hit its rate limit. */
      let limited: string | null = null;
      for (;;) {
        let target = request.target;
        if (target === null) {
          classified ??= await this.classify(request, controller.signal);
          if (controller.signal.aborted) throw abortError();
          target = await this.decideRoute(ctx, request, classified, limited);
        }
        try {
          await runOn(target);
          break;
        } catch (error) {
          if (!(error instanceof RateLimitError) || controller.signal.aborted) throw error;
          this.router?.rateLimits.mark(`${target.engine}/${target.model}`);
          // Redone on another model only while nothing was done yet: a tool that
          // already ran must not run a second time.
          if (request.target !== null || this.toolTurns.has(ctx.turnId)) throw error;
          limited = error.message;
          streamed = '';
          final = null;
        }
      }
      await recordUnreached();
      await this.emit(makeEvent('turn.completed', ctx, {}));
      return { ok: true, text: final ?? streamed };
    } catch (error) {
      const reason = stopReason();
      const cancelled = reason === null && isAbort(error);
      const message = reason ?? messageOf(error);
      if (!cancelled) await recordUnreached();
      const failed = makeEvent('turn.failed', ctx, { code: cancelled ? 'cancelled' : 'driver_error', message });
      try {
        await this.emit(failed);
      } catch (persistError) {
        // The disk is refusing writes. Subscribers must still learn the turn is
        // over, otherwise the window would show it streaming forever.
        console.error('harness: could not persist turn.failed', persistError);
        this.bus.publish(failed);
      }
      return { ok: false, cancelled, message };
    } finally {
      this.tokens.revoke(token);
      // Whatever this turn started (child turns) ends with it.
      controller.abort();
      // Whatever happened, the thread is free again and the turn is forgotten.
      this.turns.delete(ctx.turnId);
      this.toolTurns.delete(ctx.turnId);
      this.posts.delete(ctx.turnId);
      if (!scope.child) {
        this.roots.delete(ctx.turnId);
        if (this.activeByThread.get(ctx.threadId)?.turnId === ctx.turnId) this.activeByThread.delete(ctx.threadId);
      }
    }
  }
}

function hasTools(bot: BotConfig): boolean {
  return bot.mcpServers.length > 0 || bot.internalTools.length > 0;
}

function botKey(threadId: string, botId: string): string {
  return JSON.stringify([threadId, botId]);
}

/** What `turn.started` says the turn runs on. A bot in `auto` does not know yet: its route event says it. */
function startedAs(target: Target | null): { engine: string; model: string } {
  return target === null ? { engine: AUTO_MODEL, model: AUTO_MODEL } : { engine: target.engine, model: target.model };
}

/** `inGroup`: a member of a thread with several bots can always read the thread, so it has a tool. */
function requestFor(bot: BotConfig, target: Target | null, prompt: string, inGroup: boolean, profile: Pick<ProfileData, 'name' | 'about' | 'rules'>): TurnRequest {
  return { target, allowedEngines: bot.allowedEngines, prompt, systemPrompt: composeInstructions(bot.instructions, profile), hasTools: inGroup || hasTools(bot) };
}

function sessionKey(threadId: string, botId: string | null, engine: string): string {
  return JSON.stringify([threadId, botId, engine]);
}

/** A driver output plus the context only the harness knows. */
/** Enough to tell two sets of instructions apart; the text itself is not stored with the session. */
function hashInstructions(instructions: string): string {
  return createHash('sha256').update(instructions).digest('hex').slice(0, 16);
}

function stamp(output: DriverOutput, ctx: EventContext, engine: string, instructionsHash: string): CanonicalEvent {
  switch (output.type) {
    case 'text.delta':
      return makeEvent('text.delta', ctx, output.data);
    case 'text.done':
      return makeEvent('text.done', ctx, output.data);
    case 'turn.usage':
      return makeEvent('turn.usage', ctx, output.data);
    case 'session.ref':
      return makeEvent('session.ref', ctx, { engine, sessionRef: output.data.sessionRef, instructionsHash });
  }
}
