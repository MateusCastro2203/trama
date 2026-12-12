import { describe, expect, test } from 'vitest';
import { makeEvent, parseEvent, type CanonicalEvent, type EventData } from '../../src/core/events.ts';
import { emptyThread, foldEvent, foldThread } from '../../src/core/fold.ts';

const ctx = { threadId: 'dm-a', turnId: 't1', botId: 'a' };
const started = makeEvent('turn.started', ctx, { engine: 'auto', model: 'auto' });
const data = (change: Partial<EventData['route.decided']> = {}): EventData['route.decided'] => ({
  taskType: 'synthesis',
  difficulty: 'medium',
  classifiedBy: 'rules',
  candidates: [
    { model: 'claude/haiku', score: 60, costWeight: 1, status: 'below_minimum' },
    { model: 'claude/sonnet', score: 80, costWeight: 3, status: 'eligible' },
  ],
  chosen: 'claude/sonnet',
  reason: 'cheapest_eligible',
  ...change,
});
const route = (change: Partial<EventData['route.decided']> = {}) => makeEvent('route.decided', ctx, data(change));

describe('route.decided', () => {
  test('survives a JSON round trip, with and without the classifier cost', () => {
    for (const event of [route(), route({ classifiedBy: 'model', classifier: { model: 'claude/haiku', inputTokens: 20, outputTokens: 9 } })]) {
      expect(parseEvent(JSON.parse(JSON.stringify(event)))).toEqual(event);
    }
  });

  test.each([
    ['an unknown task type', { taskType: 'poetry' }],
    ['an unknown difficulty', { difficulty: 'extreme' }],
    ['an unknown classifier', { classifiedBy: 'vibes' }],
    ['an unknown reason', { reason: 'because' }],
    ['an unknown candidate status', { candidates: [{ model: 'claude/haiku', score: 1, costWeight: 1, status: 'maybe' }] }],
    ['more than 30 candidates', { candidates: Array.from({ length: 31 }, (_, i) => ({ model: `e/m${i}`, score: 1, costWeight: 1, status: 'eligible' })) }],
    ['an empty chosen model', { chosen: '' }],
    ['a negative token count', { classifier: { model: 'claude/haiku', inputTokens: -1, outputTokens: 0 } }],
    ['an extra field', { note: 'x' }],
  ])('rejects %s', (_name, change) => {
    expect(() => parseEvent({ ...route(), data: { ...data(), ...change } })).toThrow();
  });
});

describe('folding route.decided', () => {
  const last = (events: CanonicalEvent[]) => foldThread('dm-a', events).messages.at(-1)!;

  test('a message has no route until one is decided', () => {
    expect(last([started]).route).toBeNull();
  });

  test('the route is kept on the message: what was chosen, for what kind of task, and why', () => {
    expect(last([started, route()]).route).toEqual({ chosen: 'claude/sonnet', taskType: 'synthesis', difficulty: 'medium', reason: 'cheapest_eligible' });
  });

  test('a second route in the same turn replaces the first and drops the text of the model that was given up', () => {
    const message = last([
      started,
      route(),
      makeEvent('text.delta', ctx, { text: 'half an ans' }),
      route({ chosen: 'claude/opus', reason: 'retry_after_rate_limit' }),
      makeEvent('text.delta', ctx, { text: 'fresh' }),
    ]);
    expect(message.route).toMatchObject({ chosen: 'claude/opus', reason: 'retry_after_rate_limit' });
    expect(message.text).toBe('fresh');
  });

  test('a route for an unknown or finished turn returns the same state', () => {
    const empty = emptyThread('dm-a');
    expect(foldEvent(empty, route())).toBe(empty);
    const finished = foldThread('dm-a', [started, makeEvent('turn.completed', ctx, {})]);
    expect(foldEvent(finished, route())).toBe(finished);
  });

  test('folding never changes the state it was given', () => {
    const before = foldThread('dm-a', [started, makeEvent('text.delta', ctx, { text: 'x' })]);
    const snapshot = JSON.stringify(before.messages);
    foldEvent(before, route());
    expect(JSON.stringify(before.messages)).toBe(snapshot);
  });
});
