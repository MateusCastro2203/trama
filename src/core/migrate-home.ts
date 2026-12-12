// The project used to be called Cookies-Bot and kept its data in ~/.cookies-bot.
// On the first start under the new name that folder is moved, once, so the
// conversations a person already has are still there.

import { rename, stat } from 'node:fs/promises';

export const LEGACY_HOME_NAME = '.cookies-bot';

const LEGACY_ENV_PREFIX = 'COOKIES_';

/**
 * Environment variables still set under the old prefix, each with the name
 * that replaced it. The core refuses to start when there is one: ignored in
 * silence, an old `COOKIES_HOME=<test folder>` would run on the real data.
 */
export function staleEnvNames(env: NodeJS.ProcessEnv): { old: string; now: string }[] {
  return Object.keys(env)
    .filter((name) => name.startsWith(LEGACY_ENV_PREFIX))
    .sort()
    .map((name) => ({ old: name, now: `TRAMA_${name.slice(LEGACY_ENV_PREFIX.length)}` }));
}

export type HomeMigration = 'moved' | 'none' | 'both_exist';

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Moves the old data folder to where the data now lives.
 *
 * A move, not a copy: a rename either happens whole or not at all, so the core
 * never starts on half a folder. Nothing is ever merged or deleted: when both
 * folders exist the new one is used and the old one is left for the person to
 * look at. A folder the person chose themselves (`explicit`) is never the
 * target: they said where the data is.
 *
 * Rejects when the move itself fails; the old folder is then untouched.
 */
export async function migrateLegacyHome(options: { explicit: boolean; home: string; legacy: string }): Promise<HomeMigration> {
  if (options.explicit) return 'none';
  if (!(await isDirectory(options.legacy))) return 'none';
  if (await exists(options.home)) return 'both_exist';
  await rename(options.legacy, options.home);
  return 'moved';
}
