// @vitest-environment jsdom
import { beforeEach, describe, expect, test } from 'vitest';
import { DEFAULT_PREFS, readPrefs, sendsOn, writePrefs } from '../../web/src/prefs.ts';

beforeEach(() => localStorage.clear());

describe('window preferences', () => {
  test('nothing saved: Enter sends, notices are on, tool calls show, text and width are the usual', () => {
    expect(readPrefs()).toEqual({ sendKey: 'enter', notify: true, showTools: true, textSize: 'normal', chatWidth: 'normal' });
    expect(DEFAULT_PREFS).toEqual({ sendKey: 'enter', notify: true, showTools: true, textSize: 'normal', chatWidth: 'normal' });
  });

  test('what is written is read back', () => {
    const chosen = { sendKey: 'mod-enter', notify: false, showTools: false, textSize: 'large', chatWidth: 'wide' } as const;
    writePrefs(chosen);
    expect(readPrefs()).toEqual(chosen);
  });

  test.each([['not JSON', '{oops'], ['a list', '[1]'], ['unknown values', '{"sendKey":"tab","notify":"yes","showTools":0,"textSize":"huge","chatWidth":900}']])('saved text that is %s falls back to the defaults, field by field', (_label, text) => {
    localStorage.setItem('trama.prefs', text);
    expect(readPrefs()).toEqual(DEFAULT_PREFS);
  });

  test('a good field survives a bad one', () => {
    localStorage.setItem('trama.prefs', '{"sendKey":"mod-enter","notify":7,"extra":1}');
    expect(readPrefs()).toEqual({ ...DEFAULT_PREFS, sendKey: 'mod-enter' });
  });

  test('what was saved before the look could be chosen still reads, with the usual look', () => {
    localStorage.setItem('trama.prefs', '{"sendKey":"mod-enter","notify":false}');
    expect(readPrefs()).toEqual({ sendKey: 'mod-enter', notify: false, showTools: true, textSize: 'normal', chatWidth: 'normal' });
  });
});

describe('sendsOn', () => {
  const key = (over: Partial<{ key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; isComposing: boolean }>) => ({ key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false, isComposing: false, ...over });

  test('Enter mode: Enter sends; with Shift it is a new line', () => {
    expect(sendsOn('enter', key({}))).toBe(true);
    expect(sendsOn('enter', key({ shiftKey: true }))).toBe(false);
    expect(sendsOn('enter', key({ metaKey: true }))).toBe(true);
  });

  test('Cmd/Ctrl+Enter mode: plain Enter is a new line; with Cmd or Ctrl it sends', () => {
    expect(sendsOn('mod-enter', key({}))).toBe(false);
    expect(sendsOn('mod-enter', key({ shiftKey: true }))).toBe(false);
    expect(sendsOn('mod-enter', key({ metaKey: true }))).toBe(true);
    expect(sendsOn('mod-enter', key({ ctrlKey: true }))).toBe(true);
  });

  test('an Enter that confirms an IME candidate never sends; other keys never send', () => {
    expect(sendsOn('enter', key({ isComposing: true }))).toBe(false);
    expect(sendsOn('mod-enter', key({ metaKey: true, isComposing: true }))).toBe(false);
    expect(sendsOn('enter', key({ key: 'a' }))).toBe(false);
  });
});
