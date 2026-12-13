// Canonical event: the single format the core uses to describe what happened.
// Drivers translate each engine's native protocol into this; the log, the CLI
// and the window all consume the same stream.

import { randomUUID } from 'node:crypto';
import { z } from 'zod';

/** Thread ids become file names, so the format is deliberately strict. */
export const THREAD_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

const base = {
  id: z.string().min(1),
  ts: z.iso.datetime(),
  threadId: z.string().regex(THREAD_ID_RE),
  turnId: z.string().min(1).nullable(),
  botId: z.string().min(1).nullable(),
};

const textData = z.strictObject({ text: z.string() });

/** Limits for tool events. Drivers cut what they emit to fit. */
export const TOOL_ID_MAX_CHARS = 200;
/** Longest task one bot can hand to another. */
export const TASK_MAX_CHARS = 4_000;
export const TOOL_INPUT_MAX_CHARS = 2_000;
/** A file a command would run, shown on the approval card: never cut, so there is a size it must fit. */
export const APPROVAL_SCRIPT_MAX_CHARS = 8_000;
export const APPROVAL_SCRIPTS_MAX = 4;
/** `path` is relative to the workspace, or to the folder of the connector. `use: 'lost'`: not something the call runs, but what it destroys.
 *  `sha256` is of the file's bytes when the person was asked. */
export type ApprovalScript = { path: string; sha256: string; text: string; use?: 'lost' };
/** Longest note a bot can post to the thread in the middle of a turn. */
export const POST_MAX_CHARS = 4_000;
export const TOOL_PREVIEW_MAX_CHARS = 500;

export const TASK_TYPES = ['conversation', 'extraction', 'synthesis', 'code', 'reasoning'] as const;
export type TaskType = (typeof TASK_TYPES)[number];
export const DIFFICULTIES = ['low', 'medium', 'high'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];
export const CANDIDATE_STATUSES = ['eligible', 'below_minimum', 'not_allowed', 'unavailable', 'rate_limited'] as const;
export type CandidateStatus = (typeof CANDIDATE_STATUSES)[number];
export const ROUTE_REASONS = ['cheapest_eligible', 'best_available', 'retry_after_rate_limit'] as const;
export type RouteReason = (typeof ROUTE_REASONS)[number];
export const MAX_ROUTE_CANDIDATES = 30;
/** `engine/model`, as in a bot's configuration. */
const modelName = z.string().min(1).max(200);

const toolRef = z.strictObject({ toolId: z.string().min(1).max(TOOL_ID_MAX_CHARS) });

/** The schedule a request came from. Its name is one line: it is printed in front of what a bot reads. */
const scheduleRef = z.strictObject({ id: z.string().min(1).max(64), name: z.string().min(1).max(80).regex(/^[^\r\n\u0000-\u001f\u2028\u2029]*$/) });

const eventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...base,
    type: z.literal('user.message'),
    data: z.strictObject({ text: z.string(), to: z.string().min(1).max(64).optional(), schedule: scheduleRef.optional() }),
  }),
  z.strictObject({ ...base, type: z.literal('bot.posted'), data: z.strictObject({ text: z.string().min(1).max(POST_MAX_CHARS) }) }),
  z.strictObject({
    ...base,
    type: z.literal('turn.started'),
    data: z.strictObject({
      engine: z.string().min(1),
      model: z.string().min(1),
      parentTurnId: z.string().min(1).max(TOOL_ID_MAX_CHARS).optional(),
      task: z.string().max(TASK_MAX_CHARS).optional(),
      scheduleId: z.string().min(1).max(64).optional(),
    }),
  }),
  z.strictObject({ ...base, type: z.literal('text.delta'), data: textData }),
  z.strictObject({ ...base, type: z.literal('text.done'), data: textData }),
  z.strictObject({
    ...base,
    type: z.literal('turn.usage'),
    data: z.strictObject({
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
    }),
  }),
  z.strictObject({ ...base, type: z.literal('turn.completed'), data: z.strictObject({}) }),
  z.strictObject({
    ...base,
    type: z.literal('turn.failed'),
    data: z.strictObject({
      code: z.enum(['cancelled', 'driver_error']),
      message: z.string(),
    }),
  }),
  z.strictObject({
    ...base,
    type: z.literal('session.ref'),
    data: z.strictObject({
      engine: z.string().min(1),
      sessionRef: z.string().min(1).max(200),
      instructionsHash: z.string().min(1).max(64).optional(),
    }),
  }),
  z.strictObject({
    ...base,
    type: z.literal('tool.requested'),
    data: z.strictObject({
      toolId: z.string().min(1).max(TOOL_ID_MAX_CHARS),
      name: z.string().min(1).max(TOOL_ID_MAX_CHARS),
      input: z.string().max(TOOL_INPUT_MAX_CHARS),
    }),
  }),
  z.strictObject({
    ...base,
    type: z.literal('tool.result'),
    data: z.strictObject({
      toolId: z.string().min(1).max(TOOL_ID_MAX_CHARS),
      ok: z.boolean(),
      preview: z.string().max(TOOL_PREVIEW_MAX_CHARS),
    }),
  }),
  z.strictObject({
    ...base,
    type: z.literal('route.decided'),
    data: z.strictObject({
      taskType: z.enum(TASK_TYPES),
      difficulty: z.enum(DIFFICULTIES),
      classifiedBy: z.enum(['rules', 'model', 'default']),
      classifier: z
        .strictObject({
          model: modelName,
          inputTokens: z.number().int().nonnegative(),
          outputTokens: z.number().int().nonnegative(),
        })
        .optional(),
      candidates: z
        .array(
          z.strictObject({
            model: modelName,
            score: z.number(),
            costWeight: z.number(),
            status: z.enum(CANDIDATE_STATUSES),
          }),
        )
        .max(MAX_ROUTE_CANDIDATES),
      chosen: modelName,
      reason: z.enum(ROUTE_REASONS),
    }),
  }),
  z.strictObject({
    ...base,
    type: z.literal('tool.approval_needed'),
    data: z.strictObject({
      toolId: z.string().min(1).max(TOOL_ID_MAX_CHARS),
      // Absent on every request that has no file to show, and on histories written before it existed.
      scripts: z
        .array(z.strictObject({ path: z.string().min(1).max(1_000), sha256: z.string().regex(/^[0-9a-f]{64}$/), text: z.string().max(APPROVAL_SCRIPT_MAX_CHARS), use: z.enum(['lost']).optional() }))
        .min(1)
        .max(APPROVAL_SCRIPTS_MAX)
        .optional(),
    }),
  }),
  z.strictObject({ ...base, type: z.literal('tool.approved'), data: toolRef }),
  z.strictObject({
    ...base,
    type: z.literal('tool.denied'),
    data: z.strictObject({
      toolId: z.string().min(1).max(TOOL_ID_MAX_CHARS),
      reason: z.enum(['user', 'timeout', 'cancelled']),
    }),
  }),
]);

export type EventType =
  | 'user.message'
  | 'turn.started'
  | 'text.delta'
  | 'text.done'
  | 'turn.usage'
  | 'turn.completed'
  | 'turn.failed'
  | 'session.ref'
  | 'tool.requested'
  | 'tool.result'
  | 'tool.approval_needed'
  | 'tool.approved'
  | 'tool.denied'
  | 'route.decided'
  | 'bot.posted';

export type EventData = {
  /** `to`: the bot the message went to. Messages recorded before threads had several bots have none. */
  'user.message': { text: string; to?: string; schedule?: { id: string; name: string } };
  /** A note a bot left in the thread in the middle of its turn. It starts nobody's turn. */
  'bot.posted': { text: string };
  /**
   * A child turn (one bot working on a task another bot delegated) names the
   * turn that asked for it and carries the task, since it has no user message.
   */
  'turn.started': { engine: string; model: string; parentTurnId?: string; task?: string; scheduleId?: string };
  'text.delta': { text: string };
  'text.done': { text: string };
  'turn.usage': { inputTokens: number; outputTokens: number };
  'turn.completed': Record<string, never>;
  'turn.failed': { code: 'cancelled' | 'driver_error'; message: string };
  /** The engine's own conversation id, kept so a later turn can continue it. */
  /**
   * `instructionsHash` identifies the instructions the session was created with.
   * An engine session keeps its original instructions, so it is only resumed
   * while the bot's instructions are still those.
   */
  'session.ref': { engine: string; sessionRef: string; instructionsHash?: string };
  /** `input` is the tool's arguments as JSON text, possibly cut short. */
  'tool.requested': { toolId: string; name: string; input: string };
  /** `preview` is the beginning of what the tool returned. */
  'tool.result': { toolId: string; ok: boolean; preview: string };
  /**
   * A sensitive tool does not run by itself. Between `tool.requested` and
   * `tool.result` the call waits for a person: needed, then approved or denied.
   * `timeout`: nobody answered. `cancelled`: the turn ended while it waited.
   */
  'tool.approval_needed': { toolId: string; scripts?: ApprovalScript[] };
  'tool.approved': { toolId: string };
  'tool.denied': { toolId: string; reason: 'user' | 'timeout' | 'cancelled' };
  /**
   * A bot in `auto` had its model picked for this turn. Its `turn.started`
   * says engine and model `auto`; this event, right after, says what was
   * chosen, among which candidates, and why. A turn redone after a rate limit
   * has a second one.
   */
  'route.decided': {
    taskType: TaskType;
    difficulty: Difficulty;
    /** `default`: the rules did not decide and the model could not be asked. */
    classifiedBy: 'rules' | 'model' | 'default';
    /** What asking a model to classify cost. Only when `classifiedBy` is `model`. */
    classifier?: { model: string; inputTokens: number; outputTokens: number };
    candidates: { model: string; score: number; costWeight: number; status: CandidateStatus }[];
    chosen: string;
    reason: RouteReason;
  };
};

export type CanonicalEvent<T extends EventType = EventType> = {
  [K in T]: {
    id: string;
    /** ISO 8601 in UTC. */
    ts: string;
    threadId: string;
    /** null only for `user.message`. */
    turnId: string | null;
    botId: string | null;
    type: K;
    data: EventData[K];
  };
}[T];

export type EventContext = {
  threadId: string;
  turnId: string | null;
  botId: string | null;
};

/** Validates an unknown value (a file line, a network body). Throws if it is not an event. */
export function parseEvent(raw: unknown): CanonicalEvent {
  return eventSchema.parse(raw) as CanonicalEvent;
}

export function makeEvent<T extends EventType>(
  type: T,
  ctx: EventContext,
  data: EventData[T],
): CanonicalEvent<T> {
  return {
    id: randomUUID(),
    ts: new Date().toISOString(),
    threadId: ctx.threadId,
    turnId: ctx.turnId,
    botId: ctx.botId,
    type,
    data,
  } as CanonicalEvent<T>;
}
