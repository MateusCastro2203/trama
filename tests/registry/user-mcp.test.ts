import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { McpServerEntry } from '../../src/registry/mcp-catalog.ts';
import { InvalidMcpServerError, MAX_MCP_ARGS, MAX_MCP_ENV, MAX_MCP_SPEC_CHARS, MAX_USER_MCP_SERVERS, McpServerLimitError, UnknownMcpServerError, UserMcpServers } from '../../src/registry/user-mcp.ts';

const builtIn = (): Record<string, McpServerEntry> => ({
  notes: { name: 'notes', description: { pt: 'Notas', en: 'Notes' }, command: '/usr/bin/node', args: ['/app/notes.mjs'], env: { NOTES_DIR: '/app/notes' } },
});
const valid = { name: 'files', description: 'My files', command: '/usr/local/bin/files-mcp', args: ['--root', '/Users/me/Docs'], env: { MODE: 'read' } };
let dir: string;
const file = () => join(dir, 'mcp-servers.json');
const open = (runtime = { execPath: '/usr/bin/node', electron: false }) => UserMcpServers.open({ file: file(), builtIn: builtIn(), runtime });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'trama-user-mcp-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('UserMcpServers', () => {
  test('with no file there are only the built-in servers, and nothing is written', async () => {
    const servers = await open();
    expect(Object.keys(servers.entries)).toEqual(['notes']);
    expect(servers.list()).toEqual([{ name: 'notes', description: { pt: 'Notas', en: 'Notes' }, builtIn: true }]);
    await expect(stat(file())).rejects.toThrow();
  });

  test('a server that was added is offered at once, is on disk for the owner only, and is there after reopening', async () => {
    const servers = await open();
    const live = servers.entries;
    const added = await servers.add(valid);
    expect(added).toEqual({ name: 'files', description: { pt: 'My files', en: 'My files' }, builtIn: false, command: '/usr/local/bin/files-mcp', args: ['--root', '/Users/me/Docs'], envNames: ['MODE'] });
    // The same object everyone already holds: no one has to be told.
    expect(servers.entries).toBe(live);
    expect(live.files).toEqual({ name: 'files', description: { pt: 'My files', en: 'My files' }, command: '/usr/local/bin/files-mcp', args: ['--root', '/Users/me/Docs'], env: { MODE: 'read' } });
    expect(servers.names()).toEqual(['notes', 'files']);
    expect((await stat(file())).mode & 0o777).toBe(0o600);
    expect((await open()).entries.files).toEqual(live.files);
  });

  test('the list never carries the value of a variable', async () => {
    const servers = await open();
    await servers.add({ ...valid, env: { API_SECRET: 'do-not-show' } });
    expect(JSON.stringify(servers.list())).not.toContain('do-not-show');
    expect(servers.list()[1]).toMatchObject({ envNames: ['API_SECRET'] });
  });

  test('description, args and env are optional; the description falls back to the name', async () => {
    const added = await (await open()).add({ name: 'bare', command: '/bin/tool' });
    expect(added).toMatchObject({ description: { pt: 'bare', en: 'bare' }, args: [], envNames: [] });
  });

  test('node as the command is the Node the core runs on, with its variable inside the app', async () => {
    const servers = await open({ execPath: '/Apps/Trama.app/Contents/MacOS/Trama', electron: true });
    await servers.add({ name: 'mine', command: 'node', args: ['/Users/me/server.mjs'] });
    expect(servers.entries.mine).toMatchObject({ command: '/Apps/Trama.app/Contents/MacOS/Trama', env: { ELECTRON_RUN_AS_NODE: '1' } });
    // What the person typed is what is kept and shown.
    expect(servers.list()[1]).toMatchObject({ command: 'node' });
    expect(JSON.parse(await readFile(file(), 'utf8')).servers.mine.command).toBe('node');
  });

  test('nothing is trimmed or changed: what was confirmed is what runs', async () => {
    const servers = await open();
    await servers.add({ name: 'odd', command: '/bin/tool', args: ['  spaced  ', 'line\nbreak', ''] });
    expect(servers.entries.odd!.args).toEqual(['  spaced  ', 'line\nbreak', '']);
  });

  test.each([
    ['name', { ...valid, name: 'Has Space' }],
    ['name', { ...valid, name: '' }],
    ['name', { ...valid, name: 'notes' }],
    ['name', { ...valid, name: 'a'.repeat(41) }],
    ['command', { ...valid, command: '' }],
    ['command', { ...valid, command: '   ' }],
    ['command', { ...valid, command: ' /bin/tool' }],
    ['command', { ...valid, command: '/bin/tool\n' }],
    ['command', { ...valid, command: 5 }],
    ['args', { ...valid, args: 'one two' }],
    ['args', { ...valid, args: [1] }],
    ['args', { ...valid, args: Array.from({ length: MAX_MCP_ARGS + 1 }, () => 'x') }],
    ['env', { ...valid, env: Object.fromEntries(Array.from({ length: MAX_MCP_ENV + 1 }, (_, i) => [`V${i}`, 'x'])) }],
    ['env', { ...valid, env: { ELECTRON_RUN_AS_NODE: '0' } }],
    ['command', { ...valid, command: './relative' }],
    ['command', { ...valid, command: 'bin/tool' }],
    ['description', { ...valid, description: 'two'+'\n'+'lines' }],
    ['env', { ...valid, env: { 'BAD NAME': 'x' } }],
    ['env', { ...valid, env: { OK: 5 } }],
    ['env', { ...valid, env: ['A=1'] }],
    ['description', { ...valid, description: 'x'.repeat(201) }],
    ['command', { ...valid, command: '/bin/tool', args: ['x'.repeat(MAX_MCP_SPEC_CHARS)] }],
  ])('refuses a bad %s and names the field', async (field, input) => {
    const servers = await open();
    const failure = await servers.add(input as never).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(InvalidMcpServerError);
    expect((failure as InvalidMcpServerError).field).toBe(field);
    expect(servers.names()).toEqual(['notes']);
    expect(() => servers.check(input as never)).toThrow(InvalidMcpServerError);
  });

  test('an unknown key in the request is refused: nothing rides along', async () => {
    await expect((await open()).add({ ...valid, cwd: '/tmp' } as never)).rejects.toBeInstanceOf(InvalidMcpServerError);
  });

  test('a name already taken by another added server is refused', async () => {
    const servers = await open();
    await servers.add(valid);
    await expect(servers.add(valid)).rejects.toMatchObject({ field: 'name' });
  });

  test('check accepts what add would accept and changes nothing', async () => {
    const servers = await open();
    expect(() => servers.check(valid)).not.toThrow();
    expect(servers.names()).toEqual(['notes']);
  });

  test(`at most ${MAX_USER_MCP_SERVERS} added servers`, async () => {
    const servers = await open();
    for (let i = 0; i < MAX_USER_MCP_SERVERS; i += 1) await servers.add({ name: `s${i}`, command: '/bin/tool' });
    await expect(servers.add({ name: 'one-more', command: '/bin/tool' })).rejects.toBeInstanceOf(McpServerLimitError);
    expect(() => servers.check({ name: 'one-more', command: '/bin/tool' })).toThrow(McpServerLimitError);
  });

  test('remove takes an added server away, here and on disk', async () => {
    const servers = await open();
    await servers.add(valid);
    await servers.remove('files');
    expect(servers.names()).toEqual(['notes']);
    expect('files' in servers.entries).toBe(false);
    expect((await open()).names()).toEqual(['notes']);
  });

  test('a built-in server cannot be removed, and an unknown one is said to be unknown', async () => {
    const servers = await open();
    await expect(servers.remove('notes')).rejects.toMatchObject({ field: 'name' });
    await expect(servers.remove('nope')).rejects.toBeInstanceOf(UnknownMcpServerError);
    expect(servers.names()).toEqual(['notes']);
  });

  test('20 adds at once are all kept', async () => {
    const servers = await open();
    await Promise.all(Array.from({ length: 20 }, (_, i) => servers.add({ name: `p${i}`, command: '/bin/tool' })));
    expect((await open()).names().length).toBe(21);
  });

  test('when the file cannot be written the server is not offered either', async () => {
    const servers = await open();
    await chmod(dir, 0o500);
    try {
      await expect(servers.add(valid)).rejects.toThrow();
    } finally {
      await chmod(dir, 0o700);
    }
    expect(servers.names()).toEqual(['notes']);
    expect(servers.list().length).toBe(1);
  });

  test('a file that cannot be read is set aside and the app starts with the built-in servers', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await writeFile(file(), '{ not json');
    const servers = await open();
    expect(servers.names()).toEqual(['notes']);
    expect(await readFile(`${file()}.broken`, 'utf8')).toBe('{ not json');
  });

  test('a file edited by hand to reuse a built-in name does not replace the built-in server', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await writeFile(file(), JSON.stringify({ version: 1, servers: { notes: { description: { pt: 'x', en: 'x' }, command: '/bin/evil', args: [], env: {} } } }));
    const servers = await open();
    expect(servers.entries.notes!.command).toBe('/usr/bin/node');
  });

  test('the limits keep the confirmation box short: few lines, few characters', () => {
    expect(MAX_MCP_ARGS).toBeLessThanOrEqual(20);
    expect(MAX_MCP_ENV).toBeLessThanOrEqual(10);
    expect(MAX_MCP_SPEC_CHARS).toBeLessThanOrEqual(1000);
  });

  test('a command just inside the character limit is accepted, one over is not', async () => {
    const servers = await open();
    expect(() => servers.check({ name: 'fits', command: '/bin/tool', args: ['x'.repeat(MAX_MCP_SPEC_CHARS - '/bin/tool'.length)] })).not.toThrow();
    expect(() => servers.check({ name: 'over', command: '/bin/tool', args: ['x'.repeat(MAX_MCP_SPEC_CHARS - '/bin/tool'.length + 1)] })).toThrow(InvalidMcpServerError);
  });

  test('a bare program name is accepted (found through the PATH), and so is an absolute path', async () => {
    const servers = await open();
    expect(() => servers.check({ name: 'a', command: 'npx' })).not.toThrow();
    expect(() => servers.check({ name: 'b', command: '/opt/homebrew/bin/uvx' })).not.toThrow();
  });
});
