import { describe, expect, test } from 'vitest';
import { makeEvent } from '../../src/core/events.ts';
import { emptyThread, foldThread } from '../../src/core/fold.ts';
import { en } from '../../web/src/i18n/en.ts';
import { pt } from '../../web/src/i18n/pt.ts';
import { previewOf, shortTime } from '../../web/src/preview.ts';

const THREAD = 'dm-a';
const turn = (turnId: string, botId = 'a') => ({ threadId: THREAD, turnId, botId });
const said = (text: string) => makeEvent('user.message', { threadId: THREAD, turnId: null, botId: null }, { text });
const started = (turnId: string, botId = 'a') => makeEvent('turn.started', turn(turnId, botId), { engine: 'fake', model: 'fast' });
const done = (turnId: string, text: string, botId = 'a') => makeEvent('text.done', turn(turnId, botId), { text });
const completed = (turnId: string, botId = 'a') => makeEvent('turn.completed', turn(turnId, botId), {});
const nameOf = (botId: string | null) => (botId === 'a' ? 'Tars' : (botId ?? ''));

describe('previewOf', () => {
  test('a conversation with no message has no preview', () => {
    expect(previewOf(emptyThread(THREAD), nameOf, en)).toBeNull();
  });

  test('the last thing a bot said, with the time of the last event', () => {
    const events = [said('hello'), started('t1'), done('t1', 'The pilot is on the 20th.'), completed('t1')];
    const thread = foldThread(THREAD, events);
    expect(previewOf(thread, nameOf, en)).toEqual({ text: 'The pilot is on the 20th.', at: thread.lastAt });
  });

  test('what the person said is marked as theirs', () => {
    expect(previewOf(foldThread(THREAD, [said('hello there')]), nameOf, en)?.text).toBe(`${en.you}: hello there`);
  });

  test('a turn that has started and said nothing yet reads as answering', () => {
    expect(previewOf(foldThread(THREAD, [said('hello'), started('t1')]), nameOf, en)?.text).toBe(en.working);
  });

  test('line breaks and runs of spaces become one space; a very long text is cut', () => {
    const thread = foldThread(THREAD, [said('q'), started('t1'), done('t1', `  first\n\n second \t third ${'x'.repeat(500)}`), completed('t1')]);
    const text = previewOf(thread, nameOf, en)!.text;
    expect(text.startsWith('first second third x')).toBe(true);
    expect(text.length).toBeLessThanOrEqual(141);
    expect(text.endsWith('…')).toBe(true);
  });

  test('a message that is only spaces is skipped for the one before it', () => {
    const thread = foldThread(THREAD, [said('real question'), started('t1'), done('t1', '   \n '), completed('t1')]);
    expect(previewOf(thread, nameOf, en)?.text).toBe(`${en.you}: real question`);
  });

  test('a turn that failed without a word says so', () => {
    const thread = foldThread(THREAD, [said('   '), started('t1'), makeEvent('turn.failed', turn('t1'), { code: 'driver_error', message: 'boom' })]);
    expect(previewOf(thread, nameOf, en)?.text).toBe(en.failed);
  });

  test('a turn one bot ran for another is not the last line: the answer of the bot that was asked is', () => {
    const child = { threadId: THREAD, turnId: 'c1', botId: 'helper' };
    const asked = [said('q'), started('t1'), makeEvent('turn.started', child, { engine: 'fake', model: 'fast', parentTurnId: 't1', task: 'find it' }), makeEvent('text.done', child, { text: 'raw facts' }), makeEvent('turn.completed', child, {})];
    // The helper has finished and the bot that was asked has said nothing yet.
    expect(previewOf(foldThread(THREAD, asked), nameOf, en)?.text).toBe(en.working);
    expect(previewOf(foldThread(THREAD, [...asked, done('t1', 'the answer'), completed('t1')]), nameOf, en)?.text).toBe('the answer');
  });

  test('in a conversation with several bots, a bot line says who', () => {
    const thread = foldThread(THREAD, [said('q'), started('t1'), done('t1', 'summary ready'), completed('t1')]);
    expect(previewOf(thread, nameOf, en, true)?.text).toBe('Tars: summary ready');
  });
});

describe('shortTime', () => {
  const now = new Date(2026, 11, 12, 15, 30);
  const iso = (date: Date) => date.toISOString();

  test('today: hour and minute', () => {
    expect(shortTime(iso(new Date(2026, 11, 12, 9, 5)), now, pt, 'pt')).toBe('09:05');
    expect(shortTime(iso(new Date(2026, 11, 12, 0, 0)), now, en, 'en')).toBe('00:00');
  });

  test('the day before: the word for yesterday, even if under 24 hours ago', () => {
    expect(shortTime(iso(new Date(2026, 11, 11, 23, 50)), now, pt, 'pt')).toBe(pt.yesterday);
    expect(shortTime(iso(new Date(2026, 11, 11, 1, 0)), now, en, 'en')).toBe(en.yesterday);
  });

  test('up to six days back: the day of the week', () => {
    expect(shortTime(iso(new Date(2026, 11, 7, 10, 0)), now, pt, 'pt')).toBe('seg');
    expect(shortTime(iso(new Date(2026, 11, 7, 10, 0)), now, en, 'en')).toBe('Mon');
  });

  test('older: day and month, in the order of the language', () => {
    expect(shortTime(iso(new Date(2026, 10, 3, 10, 0)), now, pt, 'pt')).toBe('03/11');
    expect(shortTime(iso(new Date(2026, 10, 3, 10, 0)), now, en, 'en')).toBe('11/03');
  });

  test('a time that cannot be read, or none, shows nothing', () => {
    expect(shortTime('not a date', now, pt, 'pt')).toBe('');
    expect(shortTime(null, now, pt, 'pt')).toBe('');
  });

  test('a time ahead of the clock (another machine wrote it) is shown as a time of today', () => {
    expect(shortTime(iso(new Date(2026, 11, 12, 18, 0)), now, pt, 'pt')).toBe('18:00');
  });
});
