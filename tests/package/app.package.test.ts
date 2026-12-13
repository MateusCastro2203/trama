// Builds the real Trama.app and opens it. Opt-in: TRAMA_PACKAGE=1 (slow, needs macOS and a window server).
// Never touches the real data folder: TRAMA_HOME and --user-data-dir are temporary.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

const repo = join(import.meta.dirname, '../..');
const run = promisify(execFile);
let work: string;
let appPath: string;
let child: ChildProcess | null = null;

const read = (file: string) => readFile(file, 'utf8').catch(() => '');
async function until(check: () => Promise<boolean>, label: string, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`timed out: ${label}`);
}
const processesUnder = async (path: string) => (await run('pgrep', ['-f', path]).then((r) => r.stdout, () => '')).split('\n').filter(Boolean);

/** Opens the app's binary with the environment Finder gives: system PATH only. */
function open(app: string, name: string) {
  const home = join(work, `${name} home`);
  const userData = join(work, `${name} ud`);
  child = spawn(join(app, 'Contents/MacOS/Trama'), [`--user-data-dir=${userData}`], {
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: homedir(), TRAMA_HOME: home },
    stdio: 'ignore',
  });
  return { home, log: join(userData, 'logs/core.log') };
}
async function close(app: string) {
  const proc = child!;
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  proc.kill('SIGTERM');
  await exited;
  child = null;
  await until(async () => (await processesUnder(app)).length === 0, 'no process of the app left', 10_000);
}

describe.skipIf(process.env.TRAMA_PACKAGE !== '1')('the packaged app', () => {
  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), 'trama-package-'));
    const { stdout } = await run('node', [join(repo, 'scripts/package-app.ts'), '--out', join(work, 'out')], { cwd: repo });
    appPath = stdout.trim().split('\n').at(-1)!;
  }, 300_000);
  afterEach(() => {
    if (child && child.exitCode === null) child.kill('SIGKILL');
    child = null;
  });
  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
  });

  test('the bundle has the name, the id, the icon and a signature that verifies', async () => {
    expect(appPath.endsWith('/Trama.app')).toBe(true);
    const plist = (await run('plutil', ['-convert', 'json', '-o', '-', join(appPath, 'Contents/Info.plist')])).stdout;
    expect(JSON.parse(plist)).toMatchObject({ CFBundleName: 'Trama', CFBundleIdentifier: 'dev.trama.app', CFBundleShortVersionString: '1.0.0' });
    expect(await readdir(join(appPath, 'Contents/Resources'))).toContain('electron.icns');
    await run('codesign', ['--verify', '--deep', appPath]);
  });

  test('inside there is the app and nothing of the repository', async () => {
    const inside = await readdir(join(appPath, 'Contents/Resources/app'));
    expect(inside.sort()).toEqual(['LICENSE', 'config', 'desktop', 'dist', 'mcp-servers', 'package.json']);
  });

  test('opened with the PATH Finder gives, the core starts, writes its log and finds the claude CLI', async () => {
    const { home, log } = open(appPath, 'first');
    await until(async () => (await read(join(home, 'bots.json'))).includes('"tars"'), 'bots.json written');
    await until(async () => /engine claude: /.test(await read(log)), 'engine line in the log');
    const text = await read(log);
    expect(text).toMatch(/^--- Trama 1\.0\.0 started /m);
    expect(text).toMatch(/engine fake: installed, logged in/);
    // On this machine the CLI is in ~/.local/bin, which only the engine folders reach.
    expect(text).toMatch(/engine claude: installed/);
    await close(appPath);
  }, 60_000);

  test('it also works from a folder with a space in its name', async () => {
    const moved = join(work, 'My Apps', 'Trama.app');
    await mkdir(join(work, 'My Apps'), { recursive: true });
    await cp(appPath, moved, { recursive: true, verbatimSymlinks: true });
    const { home, log } = open(moved, 'second');
    await until(async () => (await read(join(home, 'bots.json'))).includes('"tars"'), 'bots.json written');
    await until(async () => /engine fake: /.test(await read(log)), 'engine line in the log');
    await close(moved);
  }, 60_000);
});
