import { describe, expect, test, vi } from 'vitest';
import { createLoginItem, createNotifier, createRevealer } from '../../desktop/extras.mjs';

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

describe('createRevealer', () => {
  const make = (data: unknown = { home: '/Users/me/.trama', modelsFile: '/Users/me/.trama/models.yaml' }) => {
    const openFolder = vi.fn(async () => '');
    const showFile = vi.fn();
    const fetchData = vi.fn(async () => data);
    return { openFolder, showFile, fetchData, reveal: createRevealer({ fetchData, logFile: () => '/Users/me/Library/Application Support/Trama/logs/core.log', openFolder, showFile }) };
  };

  test('the data folder is opened: the path comes from the core, never from the page', async () => {
    const { reveal, openFolder, showFile } = make();
    expect(await reveal('home')).toEqual({ ok: true });
    expect(openFolder).toHaveBeenCalledWith('/Users/me/.trama');
    expect(showFile).not.toHaveBeenCalled();
  });

  test('the model table and the log are shown in their folders', async () => {
    const { reveal, showFile, fetchData } = make();
    expect(await reveal('models')).toEqual({ ok: true });
    expect(showFile).toHaveBeenLastCalledWith('/Users/me/.trama/models.yaml');
    expect(await reveal('log')).toEqual({ ok: true });
    expect(showFile).toHaveBeenLastCalledWith('/Users/me/Library/Application Support/Trama/logs/core.log');
    // The log is the shell's own file: the core is not asked.
    expect(fetchData).toHaveBeenCalledTimes(1);
  });

  test.each([['a path'], ['/etc/passwd'], [null], [{ target: 'home' }], ['HOME']])('anything but the three names is refused: %j', async (target) => {
    const { reveal, openFolder, showFile, fetchData } = make();
    expect(await reveal(target)).toEqual({ ok: false, error: 'forbidden' });
    expect(openFolder).not.toHaveBeenCalled();
    expect(showFile).not.toHaveBeenCalled();
    expect(fetchData).not.toHaveBeenCalled();
  });

  test.each([['no answer', null], ['a relative path', { home: 'relative/dir', modelsFile: 'x' }], ['a path that is not text', { home: 7, modelsFile: 7 }]])('a core that gives %s opens nothing', async (_label, data) => {
    const { reveal, openFolder, showFile } = make(data);
    expect(await reveal('home')).toEqual({ ok: false, error: 'failed' });
    expect(await reveal('models')).toEqual({ ok: false, error: 'failed' });
    expect(openFolder).not.toHaveBeenCalled();
    expect(showFile).not.toHaveBeenCalled();
  });

  test('a core that cannot be reached, or a folder the system will not open, is a failure and not a crash', async () => {
    const failing = createRevealer({ fetchData: async () => Promise.reject(new Error('down')), logFile: () => '/l', openFolder: async () => '', showFile: () => {} });
    expect(await failing('home')).toEqual({ ok: false, error: 'failed' });
    const refused = createRevealer({ fetchData: async () => ({ home: '/h', modelsFile: '/m' }), logFile: () => '/l', openFolder: async () => 'no such folder', showFile: () => {} });
    expect(await refused('home')).toEqual({ ok: false, error: 'failed' });
  });
});
