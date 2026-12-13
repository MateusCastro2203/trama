// Desktop shell.
// It does three things: start the core as a child process, open the window,
// and take both down together. It holds no agent logic; the window talks to
// the core over HTTP and SSE like any other client.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Notification, session, shell } from 'electron';
import { createLoginItem, createNotifier, createRevealer } from './extras.mjs';
import { createMcpAdder } from './mcp-confirm.mjs';
import { appendLog, coreCommand, enginePath, isAppUrl as isOwnPage } from './runtime.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILT_PAGE = join(ROOT, 'dist/web/index.html');
const DEV_URL = 'http://127.0.0.1:5173';
const IS_DEV = process.env.TRAMA_DEV === '1';

const CORE_START_TIMEOUT_MS = 10_000;
// Longer than the core's own shutdown limit (5 s), which includes stopping engine processes.
const CORE_STOP_GRACE_MS = 6_000;

const TEXT = {
  pt: {
    startFailedTitle: 'O Trama não conseguiu iniciar',
    startFailed: 'O núcleo não respondeu. Detalhes:',
    logAt: 'O registro completo está em:',
    stoppedTitle: 'O Trama parou',
    stopped: 'O núcleo encerrou de forma inesperada. Abra o aplicativo de novo. Detalhes:',
    noDetails: '(sem mensagem de erro)',
  },
  en: {
    startFailedTitle: 'Trama could not start',
    startFailed: 'The core did not respond. Details:',
    logAt: 'The full log is in:',
    stoppedTitle: 'Trama stopped',
    stopped: 'The core exited unexpectedly. Open the app again. Details:',
    noDetails: '(no error message)',
  },
};
const text = () => (app.getLocale().toLowerCase().startsWith('pt') ? TEXT.pt : TEXT.en);

/** @type {import('node:child_process').ChildProcess | null} */
let core = null;
let coreStderr = '';
let quitting = false;
/** @type {{ apiBase: string, token: string } | null} */
let config = null;
/**
 * What lets this process, and never the page, add an MCP server to the core.
 * It is not in `config`: the page has no way to read it.
 * @type {string | null}
 */
let shellToken = null;

/** Where everything the core writes to stderr is kept: opened from Finder, the app has no terminal. */
const logFile = () => join(app.getPath('userData'), 'logs', 'core.log');
/** What an error box says after the details. */
const logNote = () => `\n\n${text().logAt}\n${logFile()}`;

/** Starts the core and resolves with the port it announced. */
function startCore(token, shellSecret) {
  return new Promise((resolve, reject) => {
    const how = coreCommand({ packaged: app.isPackaged, execPath: process.execPath, root: ROOT });
    appendLog(logFile(), `--- Trama ${app.getVersion()} started ${new Date().toISOString()} ---\n`);
    const child = spawn(how.command, how.args, {
      cwd: ROOT,
      env: {
        ...process.env,
        // Opened from Finder the PATH has only the system folders: the engine CLIs live elsewhere.
        ...(app.isPackaged ? { PATH: enginePath(process.env.PATH, app.getPath('home')) } : {}),
        ...how.env,
        TRAMA_TOKEN: token,
        TRAMA_SHELL_TOKEN: shellSecret,
        TRAMA_PORT: '0',
        // The core leaves when this process does; see the stdin pipe below.
        TRAMA_EXIT_WITH_PARENT: '1',
        // A page loaded from file:// sends "Origin: null".
        TRAMA_ALLOWED_ORIGINS: IS_DEV ? `${DEV_URL},http://localhost:5173` : 'null',
      },
      // stdin stays open and unused: its closing is how the core learns we died.
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    core = child;
    // Text, not bytes: a character split between two reads must not be broken.
    child.stderr.setEncoding('utf8');

    let stdout = '';
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(
      () => settle(reject, new Error(`timed out after ${CORE_START_TIMEOUT_MS} ms\n${coreStderr}`)),
      CORE_START_TIMEOUT_MS,
    );

    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = /^TRAMA_LISTENING (\{.*\})$/m.exec(stdout);
      if (!match) return;
      try {
        settle(resolve, JSON.parse(match[1]).port);
      } catch (error) {
        settle(reject, error);
      }
    });
    child.stderr.on('data', (chunk) => {
      // Keep only the tail: this is shown in an error dialog.
      coreStderr = (coreStderr + chunk).slice(-4_000);
      appendLog(logFile(), String(chunk));
    });
    child.on('error', (error) => settle(reject, error));
    child.on('exit', (code, signal) => {
      core = null;
      // Before it ever listened: the start failed, and that has its own error box.
      const duringStart = !settled;
      settle(reject, new Error(`exited with ${code ?? signal}\n${coreStderr}`));
      if (!quitting && !duringStart) {
        // The core died under an open window: nothing on screen can work anymore.
        console.error('trama: core exited unexpectedly:', code ?? signal, coreStderr);
        appendLog(logFile(), `--- core exited unexpectedly: ${code ?? signal} ---\n`);
        dialog.showErrorBox(text().stoppedTitle, `${text().stopped}\n\n${coreStderr || text().noDetails}${logNote()}`);
        app.quit();
      }
    });
  });
}

/** Asks the core to stop, and insists if it does not. */
function stopCore() {
  return new Promise((resolve) => {
    const child = core;
    if (!child) return resolve();
    const force = setTimeout(() => child.kill('SIGKILL'), CORE_STOP_GRACE_MS);
    child.once('exit', () => {
      clearTimeout(force);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

/**
 * A form in the page asks to add an MCP server: a command that will run on
 * this machine. The page cannot add it. This shows the exact command in a
 * native box and, only with a yes, sends it to the core with the shell's secret.
 */
const addMcpServer = createMcpAdder({
  fetch,
  config: () => config,
  shellToken: () => shellToken,
  ask: async (box, window) =>
    (
      await dialog.showMessageBox(window, {
        type: 'warning',
        message: box.message,
        detail: box.detail,
        buttons: box.buttons,
        defaultId: box.defaultId,
        cancelId: box.cancelId,
        noLink: true,
      })
    ).response,
});

/** One notifier per window, so the pause between notices is kept across requests. */
const notifiers = new WeakMap();
function createNotifierFor(window) {
  let notifier = notifiers.get(window);
  if (!notifier) {
    notifier = createNotifier({
      isFocused: () => window.isFocused(),
      show: ({ title, body }) => {
        const notice = new Notification({ title, body, silent: true });
        // A click on the notice brings the window back.
        notice.on('click', () => {
          if (window.isDestroyed()) return;
          if (window.isMinimized()) window.restore();
          window.show();
          window.focus();
        });
        notice.show();
      },
    });
    notifiers.set(window, notifier);
  }
  return notifier;
}

function isAppUrl(url) {
  return isOwnPage(url, { dev: IS_DEV, devUrl: DEV_URL, builtPage: BUILT_PAGE });
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 520,
    minHeight: 420,
    title: 'Trama',
    webPreferences: {
      preload: join(ROOT, 'desktop/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // The window only ever shows the app itself. Links to the web open in the
  // system browser; anything else is dropped.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });

  if (IS_DEV) void window.loadURL(`${DEV_URL}/`);
  else void window.loadFile(BUILT_PAGE);
}

if (!app.requestSingleInstanceLock()) {
  // A second copy would start a second core over the same data folder.
  app.quit();
} else {
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  // The preload asks for the address and the secret once, at page load. Only
  // the app's own page gets an answer.
  ipcMain.on('trama:config', (event) => {
    event.returnValue = isAppUrl(event.senderFrame?.url ?? '') ? config : null;
  });

  // Only the app's own page, in its main frame, may ask.
  ipcMain.handle('trama:add-mcp-server', (event, raw, lang) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const frame = event.senderFrame;
    if (!window || !frame || frame !== event.sender.mainFrame || !isAppUrl(frame.url)) return { ok: false, error: 'forbidden' };
    return addMcpServer(raw, lang, window);
  });

  /** The window of a request, when it comes from the app's own page in its main frame; otherwise null. */
  const ownWindow = (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const frame = event.senderFrame;
    return window && frame && frame === event.sender.mainFrame && isAppUrl(frame.url) ? window : null;
  };

  // A bot finished or needs the person, and the window is not in front.
  ipcMain.handle('trama:notify', (event, input) => {
    const window = ownWindow(event);
    if (!window || !Notification.isSupported()) return false;
    return createNotifierFor(window)(input);
  });

  // "Open the data folder", "show the model table", "show the log": three names, no path from the page.
  const reveal = createRevealer({
    logFile,
    openFolder: (path) => shell.openPath(path),
    showFile: (path) => shell.showItemInFolder(path),
    fetchData: async () => {
      if (!config) throw new Error('the core is not running');
      const response = await fetch(`${config.apiBase}/data`, { headers: { Authorization: `Bearer ${config.token}` } });
      if (!response.ok) throw new Error(`core answered ${response.status}`);
      return response.json();
    },
  });
  ipcMain.handle('trama:reveal', (event, target) => (ownWindow(event) ? reveal(target) : { ok: false, error: 'forbidden' }));

  const loginItem = createLoginItem({ app });
  ipcMain.handle('trama:get-open-at-login', (event) => (ownWindow(event) ? loginItem.get() : { supported: false, enabled: false }));
  ipcMain.handle('trama:set-open-at-login', (event, enabled) => (ownWindow(event) ? loginItem.set(enabled) : { supported: false, enabled: false }));

  app.on('window-all-closed', () => app.quit());

  app.on('will-quit', (event) => {
    if (!core) return;
    // Hold the quit until the core has written what it had to write.
    event.preventDefault();
    quitting = true;
    void stopCore().then(() => app.quit());
  });

  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.quit());

  // No top-level await here: Electron emits "ready" only after this module
  // finishes loading, so awaiting it at the top level would wait forever.
  void app.whenReady().then(async () => {
    // The chat needs no camera, microphone, location or notifications.
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

    const token = randomBytes(32).toString('hex');
    try {
      shellToken = randomBytes(32).toString('hex');
      const port = await startCore(token, shellToken);
      config = { apiBase: `http://127.0.0.1:${port}`, token };
      createWindow();
    } catch (error) {
      quitting = true;
      console.error('trama: core failed to start:', error);
      appendLog(logFile(), `--- core failed to start: ${error?.message ?? error} ---\n`);
      dialog.showErrorBox(text().startFailedTitle, `${text().startFailed}\n\n${error?.message || text().noDetails}${logNote()}`);
      await stopCore();
      app.quit();
    }
  });
}
