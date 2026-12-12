import { expect, test } from 'vitest';
import { makeEvent } from '../../src/core/events.ts';
import { emptyThread, foldEvent, foldThread } from '../../src/core/fold.ts';

const THREAD = 'dm-a';
const at = <T extends { ts: string }>(event: T, ts: string): T => ({ ...event, ts });
const said = (text: string, ts: string, threadId = THREAD) => at(makeEvent('user.message', { threadId, turnId: null, botId: null }, { text }), ts);
const turn = { threadId: THREAD, turnId: 't1', botId: 'a' };

test('an empty thread has no last activity', () => {
  expect(emptyThread(THREAD).lastAt).toBeNull();
});

test('the last activity is the time of the last event applied', () => {
  const events = [
    said('hello', '2026-12-12T09:00:00.000Z'),
    at(makeEvent('turn.started', turn, { engine: 'fake', model: 'fast' }), '2026-12-12T09:00:01.000Z'),
    at(makeEvent('text.done', turn, { text: 'hi' }), '2026-12-12T09:00:05.000Z'),
    at(makeEvent('turn.completed', turn, {}), '2026-12-12T09:00:06.000Z'),
  ];
  expect(foldThread(THREAD, events.slice(0, 1)).lastAt).toBe('2026-12-12T09:00:00.000Z');
  expect(foldThread(THREAD, events).lastAt).toBe('2026-12-12T09:00:06.000Z');
});

test('an event that does not apply leaves it alone', () => {
  const first = said('hello', '2026-12-12T09:00:00.000Z');
  const state = foldThread(THREAD, [first]);
  expect(foldEvent(state, said('elsewhere', '2026-12-12T10:00:00.000Z', 'dm-b'))).toBe(state);
  expect(foldEvent(state, first)).toBe(state);
  // A turn the thread never saw start.
  expect(foldEvent(state, at(makeEvent('text.done', { ...turn, turnId: 'ghost' }, { text: 'x' }), '2026-12-12T11:00:00.000Z')).lastAt).toBe('2026-12-12T09:00:00.000Z');
});
