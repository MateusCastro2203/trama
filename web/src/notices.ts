// Which events are worth telling a person who is looking at another window.

import type { CanonicalEvent } from '../../src/core/events.ts';
import type { ThreadState } from '../../src/core/fold.ts';

export type Notice = { kind: 'done' | 'failed' | 'approval'; threadId: string; botId: string | null };

/**
 * `before` and `after` are the thread around this event. A turn counts when it
 * was the one the person asked for (the thread's active turn) and it is over;
 * a turn one bot delegated to another ends without a word. An event the window
 * already had changes nothing, and says nothing.
 */
export function noticeFor(event: CanonicalEvent, before: ThreadState, after: ThreadState): Notice | null {
  if (after === before) return null;
  const about = { threadId: event.threadId, botId: event.botId };
  if (event.type === 'tool.approval_needed') return { kind: 'approval', ...about };
  if (event.type !== 'turn.completed' && event.type !== 'turn.failed') return null;
  if (before.activeTurnId === null || before.activeTurnId !== event.turnId || after.activeTurnId !== null) return null;
  return { kind: event.type === 'turn.completed' ? 'done' : 'failed', ...about };
}
