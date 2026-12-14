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
  // A scheduled run's end is told by the schedule's own frame, which names it.
  if (before.messages.some((m) => m.id === event.turnId && m.scheduleId !== undefined)) return null;
  return { kind: event.type === 'turn.completed' ? 'done' : 'failed', ...about };
}

const TOLD = ['done', 'failed', 'expired', 'skipped', 'lost'] as const;
export type ScheduleNotice = { outcome: (typeof TOLD)[number]; botId: string; name: string };

/**
 * The data of a `schedule.run` frame, as a notice: only the bot and the
 * schedule's name are kept. A run that starts, or that the person stopped,
 * says nothing.
 */
export function scheduleNoticeOf(data: unknown): ScheduleNotice | null {
  if (typeof data !== 'object' || data === null) return null;
  const { outcome, botId, name } = data as { outcome?: unknown; botId?: unknown; name?: unknown };
  if (typeof botId !== 'string' || typeof name !== 'string') return null;
  const told = TOLD.find((item) => item === outcome);
  return told === undefined ? null : { outcome: told, botId, name };
}
