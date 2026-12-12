// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Appearance } from '../../web/src/components/settings/Appearance.tsx';
import { en } from '../../web/src/i18n/en.ts';
import { DEFAULT_PREFS, lookOf, readPrefs, resetPrefsForTests } from '../../web/src/prefs.ts';

const ta = en.settings.appearance;
beforeEach(() => {
  localStorage.clear();
  resetPrefsForTests();
});
afterEach(cleanup);

describe('Settings: Appearance', () => {
  test('shows the usual look when nothing was chosen', () => {
    render(<Appearance />);
    expect(screen.getByRole('switch', { name: ta.showTools }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText(ta.textSize) as HTMLSelectElement).value).toBe('normal');
    expect((screen.getByLabelText(ta.chatWidth) as HTMLSelectElement).value).toBe('normal');
  });

  test('each choice is kept at once, and the others stay', () => {
    render(<Appearance />);
    fireEvent.click(screen.getByRole('switch', { name: ta.showTools }));
    fireEvent.change(screen.getByLabelText(ta.textSize), { target: { value: 'large' } });
    fireEvent.change(screen.getByLabelText(ta.chatWidth), { target: { value: 'wide' } });
    expect(readPrefs()).toEqual({ ...DEFAULT_PREFS, showTools: false, textSize: 'large', chatWidth: 'wide' });
    expect(screen.getByRole('switch', { name: ta.showTools }).getAttribute('aria-checked')).toBe('false');
  });

  test('with tool calls hidden, it says approvals still show', () => {
    render(<Appearance />);
    expect(screen.getByText(ta.showToolsHint)).toBeTruthy();
  });

  test('there is no light theme and no colour to pick', () => {
    render(<Appearance />);
    expect(screen.getByText(ta.darkOnly)).toBeTruthy();
    expect(screen.getAllByRole('combobox').length).toBe(2);
  });
});

describe('lookOf', () => {
  test('the usual look sets nothing on the window', () => {
    expect(lookOf(DEFAULT_PREFS)).toEqual({});
  });
  test('another size or width is one attribute each', () => {
    expect(lookOf({ ...DEFAULT_PREFS, textSize: 'small', chatWidth: 'wide' })).toEqual({ 'data-text-size': 'small', 'data-chat-width': 'wide' });
  });
  test('the stylesheet has a rule for every value the window can set', () => {
    const css = readFileSync('web/src/styles.css', 'utf8');
    for (const rule of ['[data-text-size="small"]', '[data-text-size="large"]', '[data-chat-width="narrow"]', '[data-chat-width="wide"]']) expect(css).toContain(rule);
    // One width for the conversation, the composer and its notes: they stay aligned.
    expect(css).not.toContain('max-width: 760px');
  });
});
