import { describe, expect, test } from 'vitest';
import { makeEvent, parseEvent, POST_MAX_CHARS, type CanonicalEvent } from '../../src/core/events.ts';
import { foldThread } from '../../src/core/fold.ts';

const person = { threadId: 'g-room', turnId: null, botId: null };
const turn = (turnId: string, botId: string) => ({ threadId: 'g-room', turnId, botId });
const fold = (events: CanonicalEvent[]) => foldThread('g-room', events);

describe('events of a thread with several bots', () => {
  test('a user message may say which bot it went to', () => {
    const event = makeEvent('user.message', person, { text: '@beta hi', to: 'beta' });
    expect(parseEvent(JSON.parse(JSON.stringify(event)))).toEqual(event);
    expect(() => parseEvent({ ...event, data: { text: 'x', to: '' } })).toThrow();
    expect(() => parseEvent({ ...event, data: { text: 'x', bot: 'beta' } })).toThrow();
  });

  test('a bot posts a note inside its turn', () => {
    const event = makeEvent('bot.posted', turn('t1', 'alfa'), { text: 'three of five done' });
    expect(parseEvent(JSON.parse(JSON.stringify(event)))).toEqual(event);
    expect(() => parseEvent({ ...event, data: { text: '' } })).toThrow();
    expect(() => parseEvent({ ...event, data: { text: 'x'.repeat(POST_MAX_CHARS + 1) } })).toThrow();
    expect(() => parseEvent({ ...event, data: { text: 'x', to: 'beta' } })).toThrow();
  });
});

describe('folding a thread with several bots', () => {
  const started = (turnId: string, botId: string) => makeEvent('turn.started', turn(turnId, botId), { engine: 'fake', model: 'fast' });

  test('the message of the person keeps who it went to; an old one, with no addressee, has none', () => {
    const { messages } = fold([
      makeEvent('user.message', person, { text: 'old' }),
      makeEvent('user.message', person, { text: '@beta new', to: 'beta' }),
    ]);
    expect(messages.map((m) => [m.text, m.to])).toEqual([
      ['old', null],
      ['@beta new', 'beta'],
    ]);
  });

  test('notes are kept in order on the message of the turn that posted them', () => {
    const first = makeEvent('bot.posted', turn('t1', 'alfa'), { text: 'one' });
    const second = makeEvent('bot.posted', turn('t1', 'alfa'), { text: 'two' });
    const { messages } = fold([started('t1', 'alfa'), first, makeEvent('text.delta', turn('t1', 'alfa'), { text: 'answer' }), second]);
    expect(messages[0]).toMatchObject({ text: 'answer', to: null, posts: [{ id: first.id, text: 'one' }, { id: second.id, text: 'two' }] });
  });

  test('a note for a turn that ended, or that never started, changes nothing', () => {
    const base = [started('t1', 'alfa'), makeEvent('turn.completed', turn('t1', 'alfa'), {})];
    const before = fold(base);
    const after = fold([...base, makeEvent('bot.posted', turn('t1', 'alfa'), { text: 'late' }), makeEvent('bot.posted', turn('t9', 'alfa'), { text: 'lost' })]);
    expect(after.messages).toEqual(before.messages);
    expect(before.messages[0]!.posts).toEqual([]);
  });
});
