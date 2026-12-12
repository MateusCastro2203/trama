// The real core started the way the packaged app starts it: with ELECTRON_RUN_AS_NODE=1 in its environment.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';

const entry = join(import.meta.dirname, '../../src/api/main.ts');
const fakeClaude = join(import.meta.dirname, '../fixtures/fake-claude.mjs');
const TOKEN = 'window-token-that-must-not-be-logged';
const headers = { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
let home: string;
let child: ChildProcess | null = null;

function start(env: Record<string, string>) {
  const proc = spawn(process.execPath, [entry], {
    env: { PATH: process.env.PATH ?? '', TRAMA_HOME: home, TRAMA_TOKEN: TOKEN, TRAMA_PORT: '0', TRAMA_DEFAULT_BOTS: join(import.meta.dirname, '../fixtures/default-bots.json'), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child = proc;
  let stdout = '';
  let stderr = '';
  proc.stderr!.on('data', (chunk) => (stderr += chunk));
  const base = new Promise<string>((resolve, reject) => {
    proc.stdout!.on('data', (chunk) => {
      stdout += chunk;
      const match = /^TRAMA_LISTENING (\{.*\})$/m.exec(stdout);
      if (match) resolve(`http://127.0.0.1:${JSON.parse(match[1]!).port}`);
    });
    proc.on('exit', (code) => reject(new Error(`core exited with ${code}: ${stderr}`)));
  });
  return { base, stderr: () => stderr };
}
const until = async (check: () => boolean | Promise<boolean>) => {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('timed out');
};

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'trama-runtime-'));
});
afterEach(async () => {
  if (child && child.exitCode === null) child.kill('SIGKILL');
  child = null;
  await rm(home, { recursive: true, force: true });
});

test('the engine never receives ELECTRON_RUN_AS_NODE, and the notes server still starts', async () => {
  const argsFile = join(home, 'args.json');
  const core = start({ ELECTRON_RUN_AS_NODE: '1', TRAMA_CLAUDE_BIN: fakeClaude, FAKE_CLAUDE_MODE: 'ok', FAKE_CLAUDE_ARGSFILE: argsFile });
  const base = await core.base;
  const sent = await fetch(`${base}/threads/dm-biscoito/messages`, { method: 'POST', headers, body: JSON.stringify({ botId: 'biscoito', text: 'oi' }) });
  expect(sent.status).toBe(202);
  let seen: { envNames: string[] } | null = null;
  await until(async () => (seen = await readFile(argsFile, 'utf8').then((text) => JSON.parse(text), () => null)) !== null);
  expect(seen!.envNames).not.toContain('ELECTRON_RUN_AS_NODE');
  expect(seen!.envNames).toContain('PATH');
  const tools = (await (await fetch(`${base}/mcp-servers/notes/tools`, { headers })).json()) as { tools: { name: string }[] };
  expect(tools.tools.map((tool) => tool.name).sort()).toEqual(['list_notes', 'read_note']);
}, 30_000);

test('at start the core writes one line per engine, and never the window token', async () => {
  const core = start({ TRAMA_CLAUDE_BIN: fakeClaude });
  await core.base;
  await until(() => /engine claude: /.test(core.stderr()) && /engine fake: /.test(core.stderr()));
  expect(core.stderr()).toMatch(/^trama core: engine claude: installed, logged in$/m);
  expect(core.stderr()).toMatch(/^trama core: engine fake: installed, logged in$/m);
  expect(core.stderr()).not.toContain(TOKEN);
}, 30_000);

test('an engine that is not there is said in the same line, and the core is up all the same', async () => {
  const core = start({ TRAMA_CLAUDE_BIN: '/no/such/claude' });
  const base = await core.base;
  await until(() => /engine claude: /.test(core.stderr()));
  expect(core.stderr()).toMatch(/^trama core: engine claude: not installed \(looked for \/no\/such\/claude\)$/m);
  expect((await fetch(`${base}/health`)).status).toBe(200);
}, 30_000);

test('an engine that is installed and logged out says so', async () => {
  const core = start({ TRAMA_CLAUDE_BIN: fakeClaude, FAKE_CLAUDE_LOGGED_OUT: '1' });
  await core.base;
  await until(() => /engine claude: /.test(core.stderr()));
  expect(core.stderr()).toMatch(/^trama core: engine claude: installed, not logged in$/m);
}, 30_000);

test('an MCP server is added only with the shell secret, is kept in the data folder, and really runs', async () => {
  const SHELL = 'shell-secret-that-must-not-be-logged';
  const core = start({ TRAMA_SHELL_TOKEN: SHELL });
  const base = await core.base;
  const mine = { name: 'my-notes', command: 'node', args: [join(import.meta.dirname, '../../mcp-servers/notes.mjs')], env: { NOTES_DIR: join(import.meta.dirname, '../../config/notes-sample') } };
  const refused = await fetch(`${base}/mcp-servers`, { method: 'POST', headers, body: JSON.stringify(mine) });
  expect(refused.status).toBe(403);
  const added = await fetch(`${base}/mcp-servers`, { method: 'POST', headers: { ...headers, 'X-Trama-Shell': SHELL }, body: JSON.stringify(mine) });
  expect(added.status).toBe(201);
  expect(JSON.parse(await readFile(join(home, 'mcp-servers.json'), 'utf8')).servers['my-notes'].command).toBe('node');
  const tools = (await (await fetch(`${base}/mcp-servers/my-notes/tools`, { headers })).json()) as { tools: { name: string }[] };
  expect(tools.tools.map((tool) => tool.name).sort()).toEqual(['list_notes', 'read_note']);
  // A bot can be given the new server at once.
  const bot = await fetch(`${base}/bots`, { method: 'POST', headers, body: JSON.stringify({ name: 'Leitor', instructions: '', model: 'fake/fast', mcpServers: ['my-notes'] }) });
  expect(bot.status).toBe(201);
  const removed = await fetch(`${base}/mcp-servers/my-notes`, { method: 'DELETE', headers });
  expect(removed.status).toBe(200);
  expect((await fetch(`${base}/mcp-servers/my-notes/tools`, { headers })).status).toBe(404);
  expect(core.stderr()).not.toContain(SHELL);
}, 30_000);

test('the engine does not inherit the shell secret', async () => {
  const argsFile = join(home, 'args.json');
  const core = start({ TRAMA_SHELL_TOKEN: 'shell-secret', TRAMA_CLAUDE_BIN: fakeClaude, FAKE_CLAUDE_MODE: 'ok', FAKE_CLAUDE_ARGSFILE: argsFile });
  const base = await core.base;
  await fetch(`${base}/threads/dm-biscoito/messages`, { method: 'POST', headers, body: JSON.stringify({ botId: 'biscoito', text: 'oi' }) });
  let seen: { envNames: string[] } | null = null;
  await until(async () => (seen = await readFile(argsFile, 'utf8').then((text) => JSON.parse(text), () => null)) !== null);
  expect(seen!.envNames).not.toContain('TRAMA_SHELL_TOKEN');
}, 30_000);

test('a shell secret equal to the window token stops the core', async () => {
  const core = start({ TRAMA_SHELL_TOKEN: TOKEN });
  await expect(core.base).rejects.toThrow(/TRAMA_SHELL_TOKEN/);
});
