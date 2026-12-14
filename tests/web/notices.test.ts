import { describe, expect, test } from 'vitest';
import type { CanonicalEvent } from '../../src/core/events.ts';
import { emptyThread, foldEvent, type ThreadState } from '../../src/core/fold.ts';
import { noticeFor, scheduleNoticeOf } from '../../web/src/notices.ts';

let n = 0;
const ev = (type: string, turnId: string | null, data: unknown = {}, botId: string | null = 'tars'): CanonicalEvent => ({ id: `e${(n += 1)}`, threadId: 'dm-tars', turnId, botId, at: '2026-12-12T10:00:00.000Z', type, data }) as unknown as CanonicalEvent;
const apply = (state: ThreadState, event: CanonicalEvent) => ({ before: state, after: foldEvent(state, event), event });
const started = (turnId: string, parentTurnId?: string) => ev('turn.started', turnId, { engine: 'claude', model: 'haiku', ...(parentTurnId ? { parentTurnId } : {}) });
const running = () => foldEvent(emptyThread('dm-tars'), started('t1'));

describe('noticeFor', () => {
  test('the turn the person asked for ended: done', () => {
    const { before, after, event } = apply(running(), ev('turn.completed', 't1'));
    expect(noticeFor(event, before, after)).toEqual({ kind: 'done', threadId: 'dm-tars', botId: 'tars' });
  });

  test('it failed: failed', () => {
    const { before, after, event } = apply(running(), ev('turn.failed', 't1', { code: 'engine_error', message: 'x' }));
    expect(noticeFor(event, before, after)?.kind).toBe('failed');
  });

  test('a tool is waiting for the person: approval', () => {
    const asked = foldEvent(running(), ev('tool.requested', 't1', { toolId: 'x1', name: 'files__write_file', input: '{}' }));
    const { before, after, event } = apply(asked, ev('tool.approval_needed', 't1', { toolId: 'x1' }));
    expect(noticeFor(event, before, after)).toEqual({ kind: 'approval', threadId: 'dm-tars', botId: 'tars' });
  });

  test('a delegated turn ending inside a running one says nothing', () => {
    const state = foldEvent(running(), started('t2', 't1'));
    const { before, after, event } = apply(state, ev('turn.completed', 't2'));
    expect(after.activeTurnId).toBe('t1');
    expect(noticeFor(event, before, after)).toBeNull();
  });

  test('an event the window already had says nothing', () => {
    const done = ev('turn.completed', 't1');
    const ended = foldEvent(running(), done);
    expect(noticeFor(done, ended, foldEvent(ended, done))).toBeNull();
  });

  test('a turn a schedule started says nothing when it ends: the schedule frame tells it, with its name', () => {
    const scheduled = foldEvent(emptyThread('dm-tars'), ev('turn.started', 't9', { engine: 'claude', model: 'haiku', scheduleId: 's-1' }));
    expect(scheduled.messages[0]!.scheduleId).toBe('s-1');
    const { before, after, event } = apply(scheduled, ev('turn.completed', 't9'));
    expect(noticeFor(event, before, after)).toBeNull();
    const asked = foldEvent(scheduled, ev('tool.requested', 't9', { toolId: 'x9', name: 'shell__run_command', input: '{}' }));
    const waiting = apply(asked, ev('tool.approval_needed', 't9', { toolId: 'x9' }));
    expect(noticeFor(waiting.event, waiting.before, waiting.after)?.kind).toBe('approval');
  });

  test('text and the rest say nothing', () => {
    const { before, after, event } = apply(running(), ev('text.delta', 't1', { text: 'hi' }));
    expect(noticeFor(event, before, after)).toBeNull();
  });
});

describe('scheduleNoticeOf', () => {
  const frame = (outcome: string, extra: object = {}) => ({ scheduleId: 's-1', name: 'Morning', botId: 'tars', outcome, ...extra });

  test('each way a run ends is told, with the bot and the schedule', () => {
    for (const outcome of ['done', 'failed', 'expired', 'skipped', 'lost'] as const) {
      expect(scheduleNoticeOf(frame(outcome))).toEqual({ outcome, botId: 'tars', name: 'Morning' });
    }
  });

  test('a run that starts, or one the person stopped, says nothing', () => {
    expect(scheduleNoticeOf(frame('started'))).toBeNull();
    expect(scheduleNoticeOf(frame('cancelled'))).toBeNull();
  });

  test('what is not a schedule frame says nothing, and only the names are kept', () => {
    expect(scheduleNoticeOf(null)).toBeNull();
    expect(scheduleNoticeOf({ outcome: 'done' })).toBeNull();
    expect(scheduleNoticeOf(frame('done', { text: 'secret answer' }))).toEqual({ outcome: 'done', botId: 'tars', name: 'Morning' });
  });
});
