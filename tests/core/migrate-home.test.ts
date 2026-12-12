import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { LEGACY_HOME_NAME, migrateLegacyHome, staleEnvNames } from '../../src/core/migrate-home.ts';

let root: string;
let legacy: string;
let home: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'trama-migrate-'));
  legacy = join(root, LEGACY_HOME_NAME);
  home = join(root, '.trama');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function fillLegacy() {
  await mkdir(join(legacy, 'threads'), { recursive: true });
  await writeFile(join(legacy, 'bots.json'), '{"bots":[]}');
  await writeFile(join(legacy, 'threads', 'dm-a.ndjson'), 'line one\nline two\n');
}
const names = async (dir: string) => (await readdir(dir).catch(() => null))?.sort() ?? null;

describe('moving the data folder of the old name', () => {
  test('the old folder is called .cookies-bot', () => {
    expect(LEGACY_HOME_NAME).toBe('.cookies-bot');
  });

  test('only the old folder exists: it becomes the new one, with everything in it', async () => {
    await fillLegacy();
    expect(await migrateLegacyHome({ explicit: false, home, legacy })).toBe('moved');
    expect(await names(legacy)).toBeNull();
    expect(await names(home)).toEqual(['bots.json', 'threads']);
    expect(await readFile(join(home, 'threads', 'dm-a.ndjson'), 'utf8')).toBe('line one\nline two\n');
  });

  test('neither exists: nothing to do, and nothing is created', async () => {
    expect(await migrateLegacyHome({ explicit: false, home, legacy })).toBe('none');
    expect(await names(root)).toEqual([]);
  });

  test('only the new one exists: nothing to do', async () => {
    await mkdir(home);
    expect(await migrateLegacyHome({ explicit: false, home, legacy })).toBe('none');
  });

  test('both exist: nothing is moved, merged or deleted', async () => {
    await fillLegacy();
    await mkdir(home);
    await writeFile(join(home, 'bots.json'), 'new');
    expect(await migrateLegacyHome({ explicit: false, home, legacy })).toBe('both_exist');
    expect(await names(legacy)).toEqual(['bots.json', 'threads']);
    expect(await readFile(join(home, 'bots.json'), 'utf8')).toBe('new');
  });

  test('a data folder chosen by the person is never the target of a move', async () => {
    await fillLegacy();
    expect(await migrateLegacyHome({ explicit: true, home, legacy })).toBe('none');
    expect(await names(legacy)).toEqual(['bots.json', 'threads']);
    expect(await names(home)).toBeNull();
  });

  test('the old path is a file, not a folder: left alone', async () => {
    await writeFile(legacy, 'not a folder');
    expect(await migrateLegacyHome({ explicit: false, home, legacy })).toBe('none');
    expect(await readFile(legacy, 'utf8')).toBe('not a folder');
  });

  test('the move fails: the error comes out and the old folder is whole', async () => {
    await fillLegacy();
    const unreachable = join(root, 'no-such-parent', '.trama');
    await expect(migrateLegacyHome({ explicit: false, home: unreachable, legacy })).rejects.toThrow();
    expect(await names(legacy)).toEqual(['bots.json', 'threads']);
  });
});

describe('variables under the old prefix', () => {
  test('each is listed with the name that replaced it; others are not', () => {
    expect(staleEnvNames({ COOKIES_HOME: '/x', COOKIES_LIVE: '1', TRAMA_HOME: '/y', PATH: '/bin', MY_COOKIES_JAR: '1' })).toEqual([
      { old: 'COOKIES_HOME', now: 'TRAMA_HOME' },
      { old: 'COOKIES_LIVE', now: 'TRAMA_LIVE' },
    ]);
    expect(staleEnvNames({ TRAMA_TOKEN: 'x' })).toEqual([]);
  });
});
