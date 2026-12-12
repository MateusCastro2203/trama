// Two small things the page asks the shell for, because only the shell can do
// them: show a system notification, and open the app when the person logs in.
// Plain functions with Electron injected, so they are tested without it.

const MAX_TITLE = 80;
const MAX_BODY = 200;
const MIN_GAP_MS = 1_000;

/** One line, no control or line-separator characters, at most `max` characters. */
function oneLine(text, max) {
  return text.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, max);
}

/**
 * `notify(input)` shows `{ title, body }` and says whether it did. Nothing is
 * shown while the person is looking at the window, for input that is not two
 * texts, or within a second of the last one: a page gone wrong cannot flood
 * the screen.
 * @param {{ show: (n: { title: string, body: string }) => void, isFocused: () => boolean, now?: () => number }} deps
 */
export function createNotifier({ show, isFocused, now = Date.now }) {
  let last = -Infinity;
  return (input) => {
    if (typeof input !== 'object' || input === null) return false;
    if (typeof input.title !== 'string' || typeof input.body !== 'string') return false;
    const title = oneLine(input.title, MAX_TITLE);
    if (title === '' || isFocused()) return false;
    if (now() - last < MIN_GAP_MS) return false;
    last = now();
    show({ title, body: oneLine(input.body, MAX_BODY) });
    return true;
  };
}

/**
 * Opening at login is offered only by the installed app on a Mac: run from the
 * repository, the "app" is the Electron binary, and registering that would
 * open a bare Electron at every login.
 * @param {{ app: { isPackaged: boolean, getLoginItemSettings: () => { openAtLogin: boolean }, setLoginItemSettings: (s: { openAtLogin: boolean }) => void }, platform?: string }} deps
 */
export function createLoginItem({ app, platform = process.platform }) {
  const supported = app.isPackaged && platform === 'darwin';
  const get = () => (supported ? { supported, enabled: app.getLoginItemSettings().openAtLogin === true } : { supported: false, enabled: false });
  return {
    get,
    set(enabled) {
      if (supported && typeof enabled === 'boolean') app.setLoginItemSettings({ openAtLogin: enabled });
      return get();
    },
  };
}

const isAbsolute = (path) => typeof path === 'string' && path.startsWith('/') && !path.includes('\0');

/**
 * `reveal(target)` opens the data folder, or shows the model table or the
 * core's log in its folder. The page gives one of three names and nothing
 * else: where each thing is comes from the core (asked by the shell itself)
 * or from the shell, so a page gone wrong cannot have any other path opened.
 * @param {{ fetchData: () => Promise<unknown>, logFile: () => string, openFolder: (path: string) => Promise<string>, showFile: (path: string) => void }} deps
 */
export function createRevealer({ fetchData, logFile, openFolder, showFile }) {
  return async (target) => {
    if (target !== 'home' && target !== 'models' && target !== 'log') return { ok: false, error: 'forbidden' };
    try {
      if (target === 'log') {
        showFile(logFile());
        return { ok: true };
      }
      const data = await fetchData();
      const path = typeof data === 'object' && data !== null ? (target === 'home' ? data.home : data.modelsFile) : null;
      if (!isAbsolute(path)) return { ok: false, error: 'failed' };
      if (target === 'models') showFile(path);
      // Electron answers with an error text, empty when the folder opened.
      else if ((await openFolder(path)) !== '') return { ok: false, error: 'failed' };
      return { ok: true };
    } catch {
      return { ok: false, error: 'failed' };
    }
  };
}
