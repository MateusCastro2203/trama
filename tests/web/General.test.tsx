// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { General, type ShellExtras } from '../../web/src/components/settings/General.tsx';
import { en } from '../../web/src/i18n/en.ts';
import { pt } from '../../web/src/i18n/pt.ts';
import { readPrefs } from '../../web/src/prefs.ts';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  // The language is kept for the whole page: put it back for the next test.
  if (document.documentElement.lang === 'pt-BR') {
    render(<General shell={null} />);
    fireEvent.change(screen.getByLabelText(pt.settings.general.language), { target: { value: 'en' } });
    cleanup();
  }
});

const tg = en.settings.general;
const shell = (supported = true, enabled = false): ShellExtras => {
  let on = enabled;
  return {
    reveal: vi.fn(async () => ({ ok: true })),
    notify: vi.fn(),
    getOpenAtLogin: vi.fn(async () => ({ supported, enabled: on })),
    setOpenAtLogin: vi.fn(async (next: boolean) => ({ supported, enabled: supported ? (on = next) : false })),
  };
};
const toggle = (name: string) => screen.getByRole('switch', { name }) as HTMLButtonElement;

describe('Settings: General', () => {
  test('the language changes the whole window at once', () => {
    render(<General shell={null} />);
    fireEvent.change(screen.getByLabelText(tg.language), { target: { value: 'pt' } });
    expect(screen.getByLabelText(pt.settings.general.language)).toBeTruthy();
    expect(document.documentElement.lang).toBe('pt-BR');
  });

  test('the send key is saved', () => {
    render(<General shell={null} />);
    const select = screen.getByLabelText(tg.sendKey) as HTMLSelectElement;
    expect(select.value).toBe('enter');
    fireEvent.change(select, { target: { value: 'mod-enter' } });
    expect(readPrefs().sendKey).toBe('mod-enter');
    expect(screen.getByText(tg.sendKeyHint['mod-enter'])).toBeTruthy();
  });

  test('notices are on by default and can be turned off', async () => {
    render(<General shell={shell()} />);
    expect(toggle(tg.notify).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle(tg.notify));
    expect(toggle(tg.notify).getAttribute('aria-checked')).toBe('false');
    expect(readPrefs().notify).toBe(false);
  });

  test('outside the app there is nobody to show a notice or open at login, and the screen says so', () => {
    render(<General shell={null} />);
    expect(toggle(tg.notify).disabled).toBe(true);
    expect(toggle(tg.openAtLogin).disabled).toBe(true);
    expect(screen.getAllByText(tg.appOnly).length).toBe(2);
  });

  test('open at login shows what the system has and changes it through the shell', async () => {
    const extras = shell(true, false);
    render(<General shell={extras} />);
    await waitFor(() => expect(toggle(tg.openAtLogin).disabled).toBe(false));
    expect(toggle(tg.openAtLogin).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle(tg.openAtLogin));
    await waitFor(() => expect(toggle(tg.openAtLogin).getAttribute('aria-checked')).toBe('true'));
    expect(extras.setOpenAtLogin).toHaveBeenCalledWith(true);
  });

  test('an app that is not installed cannot open at login', async () => {
    render(<General shell={shell(false)} />);
    await waitFor(() => expect(screen.getByText(tg.installedOnly)).toBeTruthy());
    expect(toggle(tg.openAtLogin).disabled).toBe(true);
  });
});
