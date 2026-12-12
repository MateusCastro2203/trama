// The real core process starting on a machine that still has the data folder of the old name.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { makeEvent } from '../../src/core/events.ts';

const entry = join(import.meta.dirname, '../../src/api/main.ts');
const headers = { Authorization: 'Bearer secret' };
let fakeHome: string;
let child: ChildProcess | null = null;

function start(env: Record<string, string>) {
  const proc = spawn(process.execPath, [entry], { env: { PATH: process.env.PATH ?? '', HOME: fakeHome, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child = proc;
  let stdout = '';
  let stderr = '';
  proc.stdout!.on('data', (chunk) => (stdout += chunk));
  proc.stderr!.on('data', (chunk) => (stderr += chunk));
  const exited = new Promise<number | null>((resolve) => proc.on('exit', (code) => resolve(code)));
  const port = new Promise<number>((resolve, reject) => {
    proc.stdout!.on('data', () => {
      const match = /^TRAMA_LISTENING (\{.*\})$/m.exec(stdout);
      if (match) resolve(JSON.parse(match[1]!).port);
    });
    void exited.then((code) => reject(new Error(`core exited with ${code} before listening: ${stderr}`)));
  });
  port.catch(() => {});
  return { port, exited, output: () => ({ stdout, stderr }) };
}
const said = makeEvent('user.message', { threadId: 'dm-biscoito', turnId: null, botId: null }, { text: 'from before the new name' });
async function oldFolder() {
  const legacy = join(fakeHome, '.cookies-bot');
  await mkdir(join(legacy, 'threads'), { recursive: true });
  await writeFile(join(legacy, 'threads', 'dm-biscoito.ndjson'), `${JSON.stringify(said)}\n`);
  return legacy;
}
const history = async (port: number) =>
  ((await (await fetch(`http://127.0.0.1:${port}/threads/dm-biscoito/events`, { headers })).json()) as { events: { data: { text?: string } }[] }).events;

beforeEach(async () => {
  fakeHome = await mkdtemp(join(tmpdir(), 'trama-oldhome-'));
});
afterEach(async () => {
  if (child && child.exitCode === null) child.kill('SIGKILL');
  child = null;
  await rm(fakeHome, { recursive: true, force: true });
});

test('the old data folder is moved on the first start and its conversations are there', async () => {
  await oldFolder();
  const core = start({ TRAMA_TOKEN: 'secret', TRAMA_PORT: '0' });
  const events = await history(await core.port);
  expect(events.map((e) => e.data.text)).toEqual(['from before the new name']);
  expect((await readdir(fakeHome)).sort()).toEqual(['.trama']);
  expect(core.output().stderr).toContain('.cookies-bot');
}, 20_000);

test('both folders exist: the new one is used, the old one is left as it is, and the log says so', async () => {
  const legacy = await oldFolder();
  await mkdir(join(fakeHome, '.trama'));
  const core = start({ TRAMA_TOKEN: 'secret', TRAMA_PORT: '0' });
  expect(await history(await core.port)).toEqual([]);
  expect(await readdir(join(legacy, 'threads'))).toEqual(['dm-biscoito.ndjson']);
  expect(core.output().stderr).toMatch(/\.cookies-bot.*not moved|not moved.*\.cookies-bot/s);
}, 20_000);

test('a data folder given by TRAMA_HOME: the old one is never touched', async () => {
  const legacy = await oldFolder();
  const core = start({ TRAMA_TOKEN: 'secret', TRAMA_PORT: '0', TRAMA_HOME: join(fakeHome, 'chosen') });
  expect(await history(await core.port)).toEqual([]);
  expect(await readdir(join(legacy, 'threads'))).toEqual(['dm-biscoito.ndjson']);
  expect((await readdir(fakeHome)).sort()).toEqual(['.cookies-bot', 'chosen']);
}, 20_000);

test('the token under its old variable name is not read: the core refuses to start and names the new one', async () => {
  const core = start({ COOKIES_TOKEN: 'secret', TRAMA_PORT: '0' });
  expect(await core.exited).toBe(1);
  expect(core.output().stderr).toContain('TRAMA_TOKEN');
  expect(await readdir(fakeHome)).toEqual([]);
}, 20_000);

test('any other variable under the old prefix stops the start too: it would be ignored in silence, and the real data folder used', async () => {
  const legacy = await oldFolder();
  const core = start({ TRAMA_TOKEN: 'secret', TRAMA_PORT: '0', COOKIES_HOME: join(fakeHome, 'isolated'), COOKIES_DEV: '1' });
  expect(await core.exited).toBe(1);
  const { stderr } = core.output();
  expect(stderr).toContain('COOKIES_HOME');
  expect(stderr).toContain('TRAMA_HOME');
  expect(stderr).toContain('TRAMA_DEV');
  // Refused before the old folder was looked at.
  expect(await readdir(join(legacy, 'threads'))).toEqual(['dm-biscoito.ndjson']);
  expect((await readdir(fakeHome)).sort()).toEqual(['.cookies-bot']);
}, 20_000);
