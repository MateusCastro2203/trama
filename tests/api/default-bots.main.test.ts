// The real core process and the bots a new data folder starts with.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';

const entry = join(import.meta.dirname, '../../src/api/main.ts');
const fixture = join(import.meta.dirname, '../fixtures/default-bots.json');
const headers = { Authorization: 'Bearer secret' };
let home: string;
let child: ChildProcess | null = null;

function start(env: Record<string, string>) {
  const proc = spawn(process.execPath, [entry], { env: { PATH: process.env.PATH ?? '', TRAMA_HOME: home, TRAMA_TOKEN: 'secret', TRAMA_PORT: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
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
const bots = async (port: number) => ((await (await fetch(`http://127.0.0.1:${port}/bots`, { headers })).json()) as { bots: { id: string; name: string; model: string; avatar?: string }[] }).bots;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'trama-defaults-'));
});
afterEach(async () => {
  if (child && child.exitCode === null) child.kill('SIGKILL');
  child = null;
  await rm(home, { recursive: true, force: true });
});

test('a new data folder starts with one bot, Tars', async () => {
  const core = start({});
  expect((await bots(await core.port)).map((bot) => ({ id: bot.id, name: bot.name, model: bot.model, avatar: bot.avatar }))).toEqual([
    { id: 'tars', name: 'Tars', model: 'auto', avatar: 'ringed' },
  ]);
}, 20_000);

test('TRAMA_DEFAULT_BOTS names another file of starting bots', async () => {
  const core = start({ TRAMA_DEFAULT_BOTS: fixture });
  expect((await bots(await core.port)).map((bot) => bot.id)).toEqual(['biscoito', 'arquivista', 'migalha', 'farelo', 'maestro']);
}, 20_000);

test('a file of starting bots that cannot be read stops the core, which says which file', async () => {
  const core = start({ TRAMA_DEFAULT_BOTS: join(home, 'nope.json') });
  expect(await core.exited).toBe(1);
  expect(core.output().stderr).toContain('nope.json');
}, 20_000);

test('a file of starting bots with a malformed bot stops the core before anything is written', async () => {
  const file = join(home, 'bad-bots.json');
  await writeFile(file, JSON.stringify([{ id: 'x', name: 'X', instructions: '', model: 'fake/fast', mcpServers: [], command: 'rm' }]));
  const data = join(home, 'data');
  const core = start({ TRAMA_DEFAULT_BOTS: file, TRAMA_HOME: data });
  expect(await core.exited).toBe(1);
  expect(core.output().stderr).toContain('bad-bots.json');
  expect(await readdir(data).then((names) => names.includes('bots.json'), () => false)).toBe(false);
}, 20_000);
