// What changes for the shell when the app is packaged and opened from Finder:
// there is no `node` and no `claude` on the PATH, and no terminal to show errors.
// Pure helpers, free of Electron imports, so the tests can run them.

import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * How to start the core.
 * Packaged: the app's own binary, told to behave as Node, runs the bundled core.
 * From the repository: `node` runs the TypeScript source.
 * @param {{ packaged: boolean, execPath: string, root: string }} options
 * @returns {{ command: string, args: string[], env: Record<string, string> }}
 */
/**
 * Whether a page is the app's own: the only one that may get the window token,
 * which is what approves a tool call. Not "any local file": a bot can write an
 * HTML file in its workspace.
 */
export function isAppUrl(url, { dev, devUrl, builtPage }) {
  if (dev) return url.startsWith(`${devUrl}/`);
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  parsed.hash = '';
  parsed.search = '';
  return parsed.href === pathToFileURL(builtPage).href;
}

export function coreCommand(options) {
  if (options.packaged) {
    return { command: options.execPath, args: [join(options.root, 'dist/core/main.mjs')], env: { ELECTRON_RUN_AS_NODE: '1' } };
  }
  return { command: 'node', args: [join(options.root, 'src/api/main.ts')], env: {} };
}

/**
 * Folders where an engine CLI is usually installed. A fixed list on purpose:
 * asking a login shell for its PATH runs the person's shell files at every start.
 * @param {string} home
 * @returns {string[]}
 */
export function ENGINE_DIRS(home) {
  return [join(home, '.local/bin'), join(home, '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin'];
}

/**
 * The PATH for the core of a packaged app: what it got, then the engine folders.
 * @param {string | undefined} path
 * @param {string} home
 * @returns {string}
 */
export function enginePath(path, home) {
  const parts = (path ?? '').split(':').filter((part) => part !== '');
  for (const dir of ENGINE_DIRS(home)) if (!parts.includes(dir)) parts.push(dir);
  return parts.join(':');
}

export const MAX_LOG_BYTES = 1_000_000;

/**
 * Adds text to the end of a log file. Past `maxBytes` the older half goes.
 * Never throws: a log that cannot be written must not take the app down.
 * @param {string} file
 * @param {string} chunk
 * @param {number} [maxBytes]
 */
export function appendLog(file, chunk, maxBytes = MAX_LOG_BYTES) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      // No file yet.
    }
    const added = Buffer.byteLength(chunk);
    if (size + added <= maxBytes) {
      appendFileSync(file, chunk);
      return;
    }
    const all = Buffer.concat([size > 0 ? readFileSync(file) : Buffer.alloc(0), Buffer.from(chunk)]);
    // Room for the new text and about as much again before the next cut.
    const keep = Math.max(Math.min(maxBytes, added), Math.floor(maxBytes / 2));
    writeFileSync(file, all.subarray(Math.max(0, all.length - Math.min(keep, maxBytes))));
  } catch {
    // Nothing to do, and nowhere to say it.
  }
}
