import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { appendLog, coreCommand, enginePath, ENGINE_DIRS, isAppUrl } from '../../desktop/runtime.mjs';

describe('isAppUrl: the only page that may get the window token', () => {
  const built = { dev: false, devUrl: 'http://127.0.0.1:5173', builtPage: '/Apps/My Apps/Trama.app/Contents/Resources/app/web/dist/index.html' };
  test('the built page, with or without a fragment or a query', () => {
    expect(isAppUrl('file:///Apps/My%20Apps/Trama.app/Contents/Resources/app/web/dist/index.html', built)).toBe(true);
    expect(isAppUrl('file:///Apps/My%20Apps/Trama.app/Contents/Resources/app/web/dist/index.html#/settings', built)).toBe(true);
    expect(isAppUrl('file:///Apps/My%20Apps/Trama.app/Contents/Resources/app/web/dist/index.html?x=1', built)).toBe(true);
  });
  test.each([
    'file:///Users/me/Library/Application%20Support/Trama/workspace/page.html',
    'file:///Apps/My%20Apps/Trama.app/Contents/Resources/app/web/dist/other.html',
    'file:///Apps/My%20Apps/Trama.app/Contents/Resources/app/web/dist/index.html/../../x.html',
    'http://127.0.0.1:5173/',
    'https://example.com/',
    '',
    'not a url',
  ])('not %s', (url) => {
    expect(isAppUrl(url, built)).toBe(false);
  });
  test('in development, only the development server', () => {
    const dev = { ...built, dev: true };
    expect(isAppUrl('http://127.0.0.1:5173/', dev)).toBe(true);
    expect(isAppUrl('http://127.0.0.1:5173.evil.example/', dev)).toBe(false);
    expect(isAppUrl('file:///Apps/My%20Apps/Trama.app/Contents/Resources/app/web/dist/index.html', dev)).toBe(false);
  });
});

describe('coreCommand', () => {
  test('packaged: the app runs its own bundled core as Node', () => {
    expect(coreCommand({ packaged: true, execPath: '/Apps/My Apps/Trama.app/Contents/MacOS/Trama', root: '/Apps/My Apps/Trama.app/Contents/Resources/app' })).toEqual({
      command: '/Apps/My Apps/Trama.app/Contents/MacOS/Trama',
      args: ['/Apps/My Apps/Trama.app/Contents/Resources/app/dist/core/main.mjs'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    });
  });

  test('from the repository: node runs the TypeScript source, and nothing is added to the environment', () => {
    expect(coreCommand({ packaged: false, execPath: '/x/electron', root: '/repo' })).toEqual({ command: 'node', args: ['/repo/src/api/main.ts'], env: {} });
  });
});

describe('enginePath', () => {
  const home = '/Users/someone';
  const dirs = ['/Users/someone/.local/bin', '/Users/someone/.claude/local', '/opt/homebrew/bin', '/usr/local/bin'];

  test('the four folders where an engine CLI is usually installed', () => {
    expect(ENGINE_DIRS(home)).toEqual(dirs);
  });

  test('they go at the end, so what the PATH already finds still wins', () => {
    expect(enginePath('/usr/bin:/bin', home)).toBe(['/usr/bin', '/bin', ...dirs].join(':'));
  });

  test('a folder that is already there is not repeated', () => {
    expect(enginePath('/opt/homebrew/bin:/usr/bin', home)).toBe(['/opt/homebrew/bin', '/usr/bin', dirs[0], dirs[1], dirs[3]].join(':'));
  });

  test('an empty or missing PATH becomes the four folders', () => {
    expect(enginePath('', home)).toBe(dirs.join(':'));
    expect(enginePath(undefined, home)).toBe(dirs.join(':'));
  });
});

describe('appendLog', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'trama-log-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('creates the folder and adds to the end', async () => {
    const file = join(dir, 'logs', 'core.log');
    appendLog(file, 'one\n');
    appendLog(file, 'two\n');
    expect(await readFile(file, 'utf8')).toBe('one\ntwo\n');
  });

  test('past the limit the older half goes, and the newest text is still the end', async () => {
    const file = join(dir, 'core.log');
    for (let i = 0; i < 30; i += 1) appendLog(file, `${String(i).padStart(2, '0')} ${'x'.repeat(96)}\n`, 1_000);
    const text = await readFile(file, 'utf8');
    expect((await stat(file)).size).toBeLessThanOrEqual(1_000);
    expect(text.endsWith(`29 ${'x'.repeat(96)}\n`)).toBe(true);
    expect(text.includes('00 x')).toBe(false);
  });

  test('a chunk larger than the limit keeps only its end', async () => {
    const file = join(dir, 'core.log');
    appendLog(file, `${'a'.repeat(5_000)}END`, 1_000);
    const text = await readFile(file, 'utf8');
    expect(text.length).toBeLessThanOrEqual(1_000);
    expect(text.endsWith('END')).toBe(true);
  });

  test('a folder that cannot be written never throws: a log must not take the app down', () => {
    expect(() => appendLog('/dev/null/nope/core.log', 'x')).not.toThrow();
  });
});
