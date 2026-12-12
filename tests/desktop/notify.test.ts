import { describe, expect, test, vi } from 'vitest';
import { createLoginItem, createNotifier } from '../../desktop/extras.mjs';

describe('createNotifier', () => {
  const make = (focused = false) => {
    const show = vi.fn();
    return { show, notify: createNotifier({ show, isFocused: () => focused, now: (() => { let t = 0; return () => (t += 5_000); })() }) };
  };

  test('shows the title and the body when the window is in the background', () => {
    const { show, notify } = make();
    expect(notify({ title: 'Tars', body: 'Finished answering.' })).toBe(true);
    expect(show).toHaveBeenCalledWith({ title: 'Tars', body: 'Finished answering.' });
  });

  test('says nothing while the person is looking at the window', () => {
    const { show, notify } = make(true);
    expect(notify({ title: 'Tars', body: 'x' })).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });

  test.each([[null], ['text'], [{ title: 'only' }], [{ title: 7, body: 'x' }], [{ title: '', body: 'x' }]])('refuses %j', (input) => {
    const { show, notify } = make();
    expect(notify(input)).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });

  test('each text becomes one short line', () => {
    const { show, notify } = make();
    notify({ title: `a\nb c${'x'.repeat(200)}`, body: 'y'.repeat(500) });
    const shown = show.mock.calls[0]![0] as { title: string; body: string };
    expect(shown.title.startsWith('a b c')).toBe(true);
    expect(shown.title).toHaveLength(80);
    expect(shown.body).toHaveLength(200);
  });

  test('a burst is cut: at most one notice a second', () => {
    const show = vi.fn();
    let t = 10_000;
    const notify = createNotifier({ show, isFocused: () => false, now: () => t });
    expect(notify({ title: 'a', body: 'b' })).toBe(true);
    t += 300;
    expect(notify({ title: 'a', body: 'b' })).toBe(false);
    t += 800;
    expect(notify({ title: 'a', body: 'b' })).toBe(true);
    expect(show).toHaveBeenCalledTimes(2);
  });
});

describe('createLoginItem', () => {
  const fakeApp = (isPackaged: boolean, openAtLogin = false) => {
    const state = { openAtLogin };
    return { state, app: { isPackaged, getLoginItemSettings: () => ({ openAtLogin: state.openAtLogin }), setLoginItemSettings: vi.fn((next: { openAtLogin: boolean }) => void (state.openAtLogin = next.openAtLogin)) } };
  };

  test('the installed app on a Mac reads and changes it', () => {
    const { app, state } = fakeApp(true);
    const item = createLoginItem({ app, platform: 'darwin' });
    expect(item.get()).toEqual({ supported: true, enabled: false });
    expect(item.set(true)).toEqual({ supported: true, enabled: true });
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true });
    expect(state.openAtLogin).toBe(true);
  });

  test.each([['run from the repository', false, 'darwin'], ['another system', true, 'linux']])('%s: not supported, and nothing is ever registered', (_label, packaged, platform) => {
    const { app } = fakeApp(packaged, true);
    const item = createLoginItem({ app, platform });
    expect(item.get()).toEqual({ supported: false, enabled: false });
    expect(item.set(true)).toEqual({ supported: false, enabled: false });
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
  });

  test('only true and false are taken', () => {
    const { app } = fakeApp(true);
    const item = createLoginItem({ app, platform: 'darwin' });
    expect(item.set('yes' as never)).toEqual({ supported: true, enabled: false });
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
  });
});
