// Fold: turns a list of events into the state a screen can draw.
// The state of a conversation is never stored; it is computed. The same pure
// function runs over the history read from disk and over the live stream, so
// both always agree.
//
// This file must stay free of Node imports: the window bundles it too.

import type { CanonicalEvent, Difficulty, RouteReason, TaskType } from './events.ts';

/** Same number as TOOL_INPUT_MAX_CHARS in events.ts, repeated because this file imports no code. */
const INPUT_LIMIT = 2_000;

export type ToolCall = {
  id: string;
  name: string;
  /** `waiting`: held until a person approves or denies it. */
  status: 'running' | 'waiting' | 'ok' | 'error' | 'denied';
  /** The arguments as JSON text: what a person is asked to approve. */
  input: string;
  /** The input filled the limit, so what is shown may not be all of it. */
  inputTruncated: boolean;
  /** The files the call would run, as the person was shown them. Only on a call that had any. */
  scripts?: { path: string; sha256: string; text: string; use?: 'lost' }[];
};

export type Message = {
  /** Id of the `user.message` event, or the turnId for a bot message. */
  id: string;
  role: 'user' | 'bot';
  botId: string | null;
  text: string;
  status: 'streaming' | 'done' | 'failed' | 'cancelled';
  error: string | null;
  usage: { inputTokens: number; outputTokens: number } | null;
  /** Tools the bot called during this message, in order. Always empty for a user message. */
  tools: ToolCall[];
  /** For a child turn: the turn that delegated to it, and the task it was given. */
  parentTurnId: string | null;
  task: string | null;
  /** `engine/model` that answers this turn, fixed or chosen. Null for the person and while a route is not decided. */
  model: string | null;
  /** For a message of the person: the bot it went to, when the event says so. */
  to: string | null;
  /** For a request no person typed: the schedule that sent it. */
  schedule?: { id: string; name: string };
  /** For a bot's root turn that a schedule started: that schedule. */
  scheduleId?: string;
  /** Notes the bot posted to the thread during this turn, in order. */
  posts: { id: string; text: string }[];
  /** For a bot in `auto`: the model picked for this turn and why. */
  route: { chosen: string; taskType: TaskType; difficulty: Difficulty; reason: RouteReason } | null;
};

export type ThreadState = {
  threadId: string;
  messages: Message[];
  activeTurnId: string | null;
  /** Ids of every event already applied; makes folding the same event twice harmless. */
  seenIds: ReadonlySet<string>;
  /** When the last event that changed this thread happened (ISO time), for lists that show it. */
  lastAt: string | null;
};

export function emptyThread(threadId: string): ThreadState {
  return { threadId, messages: [], activeTurnId: null, seenIds: new Set(), lastAt: null };
}

/** Returns a new state with `change` applied to the still-streaming message of `turnId`. */
function updateStreaming(
  state: ThreadState,
  turnId: string | null,
  change: (message: Message) => Message,
): Message[] | null {
  const index = state.messages.findIndex(
    (m) => m.role === 'bot' && m.id === turnId && m.status === 'streaming',
  );
  if (index < 0) return null;
  const messages = state.messages.slice();
  messages[index] = change(messages[index]!);
  return messages;
}

/** A turn that ended cannot have a tool still running: whatever had no result did not finish. */
function closeTools(tools: ToolCall[]): ToolCall[] {
  return tools.some((t) => t.status === 'running' || t.status === 'waiting')
    ? tools.map((t) =>
        t.status === 'running' ? { ...t, status: 'error' } : t.status === 'waiting' ? { ...t, status: 'denied' } : t,
      )
    : tools;
}

/** Moves one tool of a streaming turn from one status to another; null if it is not in `from`. */
function moveTool(
  state: ThreadState,
  turnId: string | null,
  toolId: string,
  from: ToolCall['status'],
  to: ToolCall['status'],
): Message[] | null {
  const applies = state.messages.some(
    (m) => m.id === turnId && m.status === 'streaming' && m.tools.some((t) => t.id === toolId && t.status === from),
  );
  if (!applies) return null;
  return updateStreaming(state, turnId, (m) => ({
    ...m,
    tools: m.tools.map((t) => (t.id === toolId ? { ...t, status: to } : t)),
  }));
}

/** A root turn that ended cannot have a child still running: whatever is left streaming under it was cut off. */
function cancelDescendants(messages: Message[], rootTurnId: string | null): Message[] {
  if (rootTurnId === null) return messages;
  const family = new Set([rootTurnId]);
  let changed = false;
  const next = messages.map((m) => {
    if (m.parentTurnId === null || !family.has(m.parentTurnId)) return m;
    family.add(m.id);
    if (m.status !== 'streaming') return m;
    changed = true;
    return { ...m, status: 'cancelled' as const, tools: closeTools(m.tools) };
  });
  return changed ? next : messages;
}

/**
 * Pure: never changes `state`. An event that does not apply (other thread,
 * already seen, unknown or finished turn) returns the same object back.
 */
export function foldEvent(state: ThreadState, e: CanonicalEvent): ThreadState {
  if (e.threadId !== state.threadId || state.seenIds.has(e.id)) return state;

  let messages: Message[] | null;
  let activeTurnId = state.activeTurnId;

  switch (e.type) {
    case 'user.message':
      messages = [
        ...state.messages,
        { id: e.id, role: 'user', botId: null, text: e.data.text, status: 'done', error: null, usage: null, tools: [], parentTurnId: null, task: null, route: null, model: null, to: e.data.to ?? null, posts: [], ...(e.data.schedule === undefined ? {} : { schedule: e.data.schedule }) },
      ];
      break;

    case 'turn.started':
      if (e.turnId === null) return state;
      messages = [
        ...state.messages,
        {
          id: e.turnId,
          role: 'bot',
          botId: e.botId,
          text: '',
          status: 'streaming',
          error: null,
          usage: null,
          tools: [],
          parentTurnId: e.data.parentTurnId ?? null,
          task: e.data.task ?? null,
          route: null,
          // A bot in `auto` has no model until its route is decided.
          model: e.data.engine === 'auto' ? null : `${e.data.engine}/${e.data.model}`,
          to: null,
          posts: [],
          ...(e.data.scheduleId === undefined ? {} : { scheduleId: e.data.scheduleId }),
        },
      ];
      // The thread's active turn is the root one: a child runs inside it.
      if (e.data.parentTurnId === undefined) activeTurnId = e.turnId;
      break;

    case 'text.delta':
      messages = updateStreaming(state, e.turnId, (m) => ({ ...m, text: m.text + e.data.text }));
      break;

    case 'text.done':
      messages = updateStreaming(state, e.turnId, (m) => ({ ...m, text: e.data.text }));
      break;

    case 'turn.usage':
      messages = updateStreaming(state, e.turnId, (m) => ({ ...m, usage: { ...e.data } }));
      break;

    case 'turn.completed':
      messages = updateStreaming(state, e.turnId, (m) => ({ ...m, status: 'done', tools: closeTools(m.tools) }));
      break;

    case 'turn.failed':
      messages = updateStreaming(state, e.turnId, (m) =>
        e.data.code === 'cancelled'
          ? { ...m, status: 'cancelled', tools: closeTools(m.tools) }
          : { ...m, status: 'failed', error: e.data.message, tools: closeTools(m.tools) },
      );
      break;

    case 'tool.requested': {
      const { toolId, name, input } = e.data;
      messages = updateStreaming(state, e.turnId, (m) =>
        m.tools.some((t) => t.id === toolId)
          ? m
          : { ...m, tools: [...m.tools, { id: toolId, name, status: 'running', input, inputTruncated: input.length >= INPUT_LIMIT }] },
      );
      break;
    }

    case 'tool.result': {
      const { toolId, ok } = e.data;
      const known = state.messages.some(
        (m) => m.id === e.turnId && m.status === 'streaming' && m.tools.some((t) => t.id === toolId),
      );
      if (!known) return state;
      messages = updateStreaming(state, e.turnId, (m) => ({
        ...m,
        // A denied call stays denied: the result after it only closes the call.
        tools: m.tools.map((t) => (t.id === toolId && t.status !== 'denied' ? { ...t, status: ok ? 'ok' : 'error' } : t)),
      }));
      break;
    }

    case 'tool.approval_needed':
      messages = moveTool(state, e.turnId, e.data.toolId, 'running', 'waiting');
      if (messages !== null && e.data.scripts !== undefined) {
        const { toolId, scripts } = e.data;
        messages = messages.map((m) => (m.id === e.turnId ? { ...m, tools: m.tools.map((t) => (t.id === toolId ? { ...t, scripts } : t)) } : m));
      }
      break;

    case 'tool.approved':
      messages = moveTool(state, e.turnId, e.data.toolId, 'waiting', 'running');
      break;

    case 'tool.denied':
      messages = moveTool(state, e.turnId, e.data.toolId, 'waiting', 'denied');
      break;

    case 'route.decided': {
      const { chosen, taskType, difficulty, reason } = e.data;
      // A second route means the first model was given up: what it wrote goes with it.
      messages = updateStreaming(state, e.turnId, (m) => ({
        ...m,
        route: { chosen, taskType, difficulty, reason },
        model: chosen,
        text: m.route === null ? m.text : '',
      }));
      break;
    }

    case 'bot.posted':
      messages = updateStreaming(state, e.turnId, (m) => ({ ...m, posts: [...m.posts, { id: e.id, text: e.data.text }] }));
      break;

    case 'session.ref':
      // Bookkeeping for the harness; nothing on screen changes.
      return state;
  }

  if (messages === null) return state;

  const ended = e.type === 'turn.completed' || e.type === 'turn.failed';
  if (ended && activeTurnId === e.turnId) {
    activeTurnId = null;
    messages = cancelDescendants(messages, e.turnId);
  }

  return {
    threadId: state.threadId,
    messages,
    activeTurnId,
    seenIds: new Set(state.seenIds).add(e.id),
    lastAt: e.ts,
  };
}

export function foldThread(threadId: string, events: CanonicalEvent[]): ThreadState {
  return events.reduce(foldEvent, emptyThread(threadId));
}
