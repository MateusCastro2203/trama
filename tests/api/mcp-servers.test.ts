// Who may add an MCP server: only the shell, with a secret the page never gets.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApp } from '../../src/api/server.ts';
import { EventBus } from '../../src/core/bus.ts';
import type { McpServerEntry } from '../../src/registry/mcp-catalog.ts';
import { UserMcpServers } from '../../src/registry/user-mcp.ts';

const TOKEN = 'window-token';
const SHELL = 'shell-secret';
const window = { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const shell = { ...window, 'X-Trama-Shell': SHELL };
const notes: McpServerEntry = { name: 'notes', description: { pt: 'Notas', en: 'Notes' }, command: '/usr/bin/node', args: ['/app/notes.mjs'], env: { NOTES_DIR: '/app/notes' } };
const mine = { name: 'files', description: 'My files', command: '/usr/local/bin/files-mcp', args: ['--root', '/Users/me'], env: { SECRET: 'do-not-show' } };

let dir: string;
let servers: UserMcpServers;
let forgotten: string[];
let app: Hono;

async function build(shellToken: string | null = SHELL) {
  servers = await UserMcpServers.open({ file: join(dir, 'mcp-servers.json'), builtIn: { notes }, runtime: { execPath: '/usr/bin/node', electron: false } });
  forgotten = [];
  app = createApp({
    harness: {} as never,
    registry: {} as never,
    drivers: {},
    bus: new EventBus(),
    token: TOKEN,
    allowedOrigins: [],
    mcpCatalog: servers.entries,
    listConnectorTools: async (name) => [{ name: `${name}-tool`, description: 'd', inputSchema: {} }],
    userMcp: { servers, shellToken, forget: async (name) => void forgotten.push(name) },
  });
}
const post = (path: string, headers: Record<string, string>, body: unknown) => app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'trama-api-mcp-'));
  await build();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('adding an MCP server', () => {
  test('the window token alone cannot add: 403, and nothing changes', async () => {
    const res = await post('/mcp-servers', window, mine);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'shell_only' });
    expect(servers.names()).toEqual(['notes']);
  });

  test.each([['wrong', 'nope'], ['the window token', TOKEN], ['empty', '']])('a %s shell secret is refused', async (_label, secret) => {
    expect((await post('/mcp-servers', { ...window, 'X-Trama-Shell': secret }, mine)).status).toBe(403);
    expect(servers.names()).toEqual(['notes']);
  });

  test('the shell secret without the window token is refused as any other request', async () => {
    expect((await post('/mcp-servers', { 'X-Trama-Shell': SHELL, 'content-type': 'application/json' }, mine)).status).toBe(401);
  });

  test('a core started without a shell secret never adds, whatever is sent', async () => {
    await build(null);
    expect((await post('/mcp-servers', { ...window, 'X-Trama-Shell': '' }, mine)).status).toBe(403);
    expect((await post('/mcp-servers', { ...window, 'X-Trama-Shell': 'null' }, mine)).status).toBe(403);
    expect(servers.names()).toEqual(['notes']);
  });

  test('with the shell secret the server is added, offered, and its variable values are not sent back', async () => {
    const res = await post('/mcp-servers', shell, mine);
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain('do-not-show');
    expect(JSON.parse(text)).toEqual({ server: { name: 'files', description: { pt: 'My files', en: 'My files' }, builtIn: false, command: '/usr/local/bin/files-mcp', args: ['--root', '/Users/me'], envNames: ['SECRET'] } });
    expect(servers.entries.files!.env).toEqual({ SECRET: 'do-not-show' });
    const tools = await app.request('/mcp-servers/files/tools', { headers: window });
    expect(await tools.json()).toEqual({ tools: [{ name: 'files-tool', description: 'd' }] });
  });

  test('the secret is not in any answer', async () => {
    const answers = [await post('/mcp-servers', shell, mine), await app.request('/mcp-servers', { headers: window }), await post('/mcp-servers', window, mine)];
    for (const answer of answers) expect(await answer.text()).not.toContain(SHELL);
  });

  test('a bad server is refused with the field, even from the shell', async () => {
    const res = await post('/mcp-servers', shell, { ...mine, name: 'notes' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_mcp_server', field: 'name' });
    expect((await post('/mcp-servers', shell, 'not an object')).status).toBe(400);
    expect((await app.request('/mcp-servers', { method: 'POST', headers: shell, body: '{broken' })).status).toBe(400);
  });
});

describe('checking, listing and removing', () => {
  test('the list says which servers are built in, shows the command of the added ones, and whether adding is possible', async () => {
    await post('/mcp-servers', shell, mine);
    const body = (await (await app.request('/mcp-servers', { headers: window })).json()) as { servers: unknown[]; canAdd: boolean };
    expect(body.canAdd).toBe(true);
    expect(body.servers).toEqual([
      { name: 'notes', description: { pt: 'Notas', en: 'Notes' }, builtIn: true },
      { name: 'files', description: { pt: 'My files', en: 'My files' }, builtIn: false, command: '/usr/local/bin/files-mcp', args: ['--root', '/Users/me'], envNames: ['SECRET'] },
    ]);
    await build(null);
    expect(((await (await app.request('/mcp-servers', { headers: window })).json()) as { canAdd: boolean }).canAdd).toBe(false);
  });

  test('check tells the window whether a server would be accepted, and adds nothing', async () => {
    expect((await post('/mcp-servers/check', window, mine)).status).toBe(200);
    const bad = await post('/mcp-servers/check', window, { ...mine, command: '' });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'invalid_mcp_server', field: 'command' });
    expect(servers.names()).toEqual(['notes']);
  });

  test('the window can remove an added server; its process is ended', async () => {
    await post('/mcp-servers', shell, mine);
    const res = await app.request('/mcp-servers/files', { method: 'DELETE', headers: window });
    expect(res.status).toBe(200);
    expect(servers.names()).toEqual(['notes']);
    expect(forgotten).toEqual(['files']);
    expect((await app.request('/mcp-servers/files/tools', { headers: window })).status).toBe(404);
  });

  test('a built-in server cannot be removed and an unknown one is 404', async () => {
    expect((await app.request('/mcp-servers/notes', { method: 'DELETE', headers: window })).status).toBe(400);
    expect((await app.request('/mcp-servers/nope', { method: 'DELETE', headers: window })).status).toBe(404);
    expect(forgotten).toEqual([]);
  });

  test('the limit is a 409', async () => {
    for (let i = 0; i < 30; i += 1) await post('/mcp-servers', shell, { name: `s${i}`, command: '/bin/tool' });
    const res = await post('/mcp-servers', shell, { name: 'one-more', command: '/bin/tool' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'mcp_server_limit' });
  });
});
