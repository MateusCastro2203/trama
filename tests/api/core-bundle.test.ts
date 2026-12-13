// The core built into one file and started from a folder laid out like the packaged app:
// <root>/dist/core/main.mjs, <root>/config, <root>/mcp-servers. No src/, no node_modules.
import { spawn, type ChildProcess } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { build } from 'vite';

const repo = join(import.meta.dirname, '../..');
const headers = { Authorization: 'Bearer secret', 'content-type': 'application/json' };
let work: string;
let child: ChildProcess | null = null;

/** Lays the app out under `root` and returns it. */
async function layOut(root: string): Promise<string> {
  await mkdir(join(root, 'dist/core'), { recursive: true });
  await cp(join(work, 'built/main.mjs'), join(root, 'dist/core/main.mjs'));
  await cp(join(repo, 'config'), join(root, 'config'), { recursive: true });
  await cp(join(repo, 'mcp-servers'), join(root, 'mcp-servers'), { recursive: true });
  return root;
}

function start(root: string, home: string, env: Record<string, string> = {}) {
  // cwd is somewhere else on purpose: the core must find its files from where it is, not from where it was started.
  const proc = spawn(process.execPath, [join(root, 'dist/core/main.mjs')], {
    cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? '', TRAMA_HOME: home, TRAMA_TOKEN: 'secret', TRAMA_PORT: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child = proc;
  let stdout = '';
  let stderr = '';
  proc.stderr!.on('data', (chunk) => (stderr += chunk));
  return new Promise<string>((resolve, reject) => {
    proc.stdout!.on('data', (chunk) => {
      stdout += chunk;
      const match = /^TRAMA_LISTENING (\{.*\})$/m.exec(stdout);
      if (match) resolve(`http://127.0.0.1:${JSON.parse(match[1]!).port}`);
    });
    proc.on('exit', (code) => reject(new Error(`core exited with ${code} before listening: ${stderr}`)));
  });
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'trama-bundle-'));
  await build({ configFile: join(repo, 'vite.core.config.ts'), root: repo, logLevel: 'silent', build: { outDir: join(work, 'built'), emptyOutDir: true } });
}, 60_000);
afterEach(() => {
  if (child && child.exitCode === null) child.kill('SIGKILL');
  child = null;
});
afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

test('the bundled core starts with only config/ and mcp-servers/ beside it', async () => {
  const root = await layOut(join(work, 'app'));
  const base = await start(root, join(work, 'home-1'));
  const bots = (await (await fetch(`${base}/bots`, { headers })).json()) as { bots: { id: string }[] };
  expect(bots.bots.map((bot) => bot.id)).toEqual(['tars']);
  const servers = (await (await fetch(`${base}/mcp-servers`, { headers })).json()) as { servers: { name: string }[] };
  expect(servers.servers.map((server) => server.name)).toEqual(['notes', 'notebook', 'tasks', 'clock', 'clipboard', 'notify', 'open', 'tables', 'git', 'web', 'files', 'shell']);
  // The catalog entry is real: the server starts from the laid-out folder and lists its tools.
  const tools = (await (await fetch(`${base}/mcp-servers/notes/tools`, { headers })).json()) as { tools: { name: string }[] };
  expect(tools.tools.map((tool) => tool.name).sort()).toEqual(['list_notes', 'read_note']);
  // A server that imports from mcp-servers/lib starts from the laid-out folder too.
  const own = (await (await fetch(`${base}/mcp-servers/tables/tools`, { headers })).json()) as { tools: { name: string; alwaysAsks?: boolean }[] };
  expect(own.tools.filter((tool) => tool.alwaysAsks).map((tool) => tool.name)).toEqual(['write_table']);
}, 30_000);

test('a turn on the fake engine completes, from a folder with a space in its name', async () => {
  const root = await layOut(join(work, 'My Apps', 'Trama app'));
  const base = await start(root, join(work, 'home 2'), { TRAMA_DEFAULT_BOTS: join(repo, 'tests/fixtures/default-bots.json') });
  const sent = await fetch(`${base}/threads/dm-farelo/messages`, { method: 'POST', headers, body: JSON.stringify({ botId: 'farelo', text: 'oi' }) });
  expect(sent.status).toBe(202);
  let types: string[] = [];
  for (let attempt = 0; attempt < 100 && !types.includes('turn.completed'); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    types = ((await (await fetch(`${base}/threads/dm-farelo/events`, { headers })).json()) as { events: { type: string }[] }).events.map((e) => e.type);
  }
  expect(types.at(-1)).toBe('turn.completed');
  const tools = (await (await fetch(`${base}/mcp-servers/notes/tools`, { headers })).json()) as { tools: { name: string }[] };
  expect(tools.tools.length).toBe(2);
}, 30_000);
