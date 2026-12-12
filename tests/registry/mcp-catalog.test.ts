import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { loadMcpCatalog, resolveRuntime } from '../../src/registry/mcp-catalog.ts';

let dir: string;
const file = () => join(dir, 'mcp-servers.json');
const description = { pt: 'Notas', en: 'Notes' };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'trama-catalog-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('loadMcpCatalog', () => {
  test('a missing file is an empty catalog', async () => {
    expect(await loadMcpCatalog(file(), '/repo')).toEqual({});
  });

  test('resolves node and repo-relative paths, leaves the rest alone', async () => {
    await writeFile(
      file(),
      JSON.stringify({
        notes: {
          description,
          command: 'node',
          args: ['mcp-servers/notes.mjs', '--flag', './local.js', 'plain'],
          env: { NOTES_DIR: 'config/notes-sample', MODE: 'read' },
        },
      }),
    );
    expect(await loadMcpCatalog(file(), '/repo')).toEqual({
      notes: {
        name: 'notes',
        description,
        command: process.execPath,
        args: ['/repo/mcp-servers/notes.mjs', '--flag', '/repo/local.js', 'plain'],
        env: { NOTES_DIR: '/repo/config/notes-sample', MODE: 'read' },
      },
    });
  });

  test('args and env are optional', async () => {
    await writeFile(file(), JSON.stringify({ tool: { description, command: '/bin/tool' } }));
    expect((await loadMcpCatalog(file(), '/repo')).tool).toMatchObject({ command: '/bin/tool', args: [], env: {} });
  });

  test.each([
    ['a name with capitals', { Notes: { description, command: 'node' } }],
    ['a name starting with a dash', { '-x': { description, command: 'node' } }],
    ['a missing command', { notes: { description } }],
    ['a missing description', { notes: { command: 'node' } }],
    ['an unknown field', { notes: { description, command: 'node', shell: true } }],
    ['a list instead of an object', [1, 2]],
  ])('refuses %s', async (_name, content) => {
    await writeFile(file(), JSON.stringify(content));
    await expect(loadMcpCatalog(file(), '/repo')).rejects.toThrow(/mcp-servers\.json/);
  });

  test('refuses a file that is not JSON', async () => {
    await writeFile(file(), '{ nope');
    await expect(loadMcpCatalog(file(), '/repo')).rejects.toThrow(/mcp-servers\.json/);
  });
});

describe('the Node an MCP server runs on', () => {
  const entries = {
    notes: { description, command: 'node', args: ['mcp-servers/notes.mjs'], env: { NOTES_DIR: 'config/notes-sample' } },
    other: { description, command: '/bin/tool', args: [], env: { MODE: 'read' } },
  };

  test('resolveRuntime: node becomes the binary the core runs on; anything else is left alone', () => {
    expect(resolveRuntime('node', { execPath: '/usr/bin/node', electron: false })).toEqual({ command: '/usr/bin/node', env: {} });
    expect(resolveRuntime('/bin/tool', { execPath: '/usr/bin/node', electron: false })).toEqual({ command: '/bin/tool', env: {} });
    expect(resolveRuntime('nodemon', { execPath: '/usr/bin/node', electron: true })).toEqual({ command: 'nodemon', env: {} });
  });

  test('resolveRuntime: inside the packaged app the binary is Electron, told to behave as Node', () => {
    expect(resolveRuntime('node', { execPath: '/Apps/Trama.app/Contents/MacOS/Trama', electron: true })).toEqual({
      command: '/Apps/Trama.app/Contents/MacOS/Trama',
      env: { ELECTRON_RUN_AS_NODE: '1' },
    });
  });

  test('the catalog applies it: only the server whose command is node gets the variable', async () => {
    await writeFile(file(), JSON.stringify(entries));
    const catalog = await loadMcpCatalog(file(), '/app', { execPath: '/Apps/Trama.app/Contents/MacOS/Trama', electron: true });
    expect(catalog.notes).toMatchObject({
      command: '/Apps/Trama.app/Contents/MacOS/Trama',
      env: { NOTES_DIR: '/app/config/notes-sample', ELECTRON_RUN_AS_NODE: '1' },
    });
    expect(catalog.other).toMatchObject({ command: '/bin/tool', env: { MODE: 'read' } });
    expect('ELECTRON_RUN_AS_NODE' in catalog.other!.env).toBe(false);
  });

  test('the catalog file cannot switch the variable off for a node server', async () => {
    await writeFile(file(), JSON.stringify({ notes: { ...entries.notes, env: { ELECTRON_RUN_AS_NODE: '0' } } }));
    const catalog = await loadMcpCatalog(file(), '/app', { execPath: '/x/Trama', electron: true });
    expect(catalog.notes!.env.ELECTRON_RUN_AS_NODE).toBe('1');
  });
});
