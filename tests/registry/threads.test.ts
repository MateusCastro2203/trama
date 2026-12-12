import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { InvalidThreadError, MAX_THREADS, MAX_THREAD_BOTS, ThreadLimitError, ThreadRegistry, UnknownThreadError } from '../../src/registry/threads.ts';

let dir: string;
let file: string;
let bots: string[];
const open = () => ThreadRegistry.open({ file, botIds: () => bots });
const room = { title: 'Redação', botIds: ['coletor', 'redator'], defaultBotId: 'redator' };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cookies-threads-'));
  file = join(dir, 'threads.json');
  bots = ['coletor', 'redator', 'pauteiro'];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('the registry of group threads', () => {
  test('starts empty and keeps what is created across restarts', async () => {
    const registry = await open();
    expect(registry.list()).toEqual([]);
    const created = await registry.create(room);
    expect(created).toEqual({ id: 'g-redacao', ...room });
    expect((await open()).list()).toEqual([created]);
    expect(registry.get('g-redacao')).toEqual(created);
    expect(registry.get('nope')).toBeNull();
  });

  test('what it hands out is a copy', async () => {
    const registry = await open();
    (await registry.create(room)).botIds.push('x');
    registry.list()[0]!.botIds.push('y');
    expect(registry.get('g-redacao')!.botIds).toEqual(['coletor', 'redator']);
  });

  test('ids come from the title, never repeat and are never handed out again', async () => {
    const registry = await open();
    expect((await registry.create({ ...room, title: '!!!' })).id).toBe('g-conversa');
    await registry.create(room);
    await registry.remove('g-redacao');
    expect((await registry.create(room)).id).toBe('g-redacao-2');
    expect((await registry.create({ ...room, title: 'x'.repeat(60) })).id).toMatch(/^g-x{40}$/);
  });

  test.each([
    ['an empty title', { title: '   ' }, 'title'],
    ['a title over 60 characters', { title: 'x'.repeat(61) }, 'title'],
    ['no bots', { botIds: [] }, 'botIds'],
    ['a bot that does not exist', { botIds: ['coletor', 'ghost'] }, 'botIds'],
    ['a repeated bot', { botIds: ['redator', 'redator'] }, 'botIds'],
    ['something that is not a list', { botIds: 'redator' }, 'botIds'],
    ['a default that is not a member', { defaultBotId: 'pauteiro' }, 'defaultBotId'],
  ])('%s is refused', async (_name, change, field) => {
    const registry = await open();
    const error = await registry.create({ ...room, ...change } as never).catch((e) => e);
    expect(error).toBeInstanceOf(InvalidThreadError);
    expect(error.field).toBe(field);
    expect(registry.list()).toEqual([]);
  });

  test('more bots than a thread can hold is refused', async () => {
    bots = Array.from({ length: MAX_THREAD_BOTS + 1 }, (_, i) => `b${i}`);
    const error = await (await open()).create({ title: 'Big', botIds: bots, defaultBotId: 'b0' }).catch((e) => e);
    expect(error).toMatchObject({ field: 'botIds' });
  });

  test('two threads cannot have the same title, whatever the case', async () => {
    const registry = await open();
    await registry.create(room);
    await expect(registry.create({ ...room, title: 'REDAÇÃO' })).rejects.toMatchObject({ field: 'title' });
    await expect(registry.update('g-redacao', { ...room, title: 'redação' })).resolves.toMatchObject({ title: 'redação' });
  });

  test('the limit of threads', async () => {
    const registry = await open();
    for (let i = 0; i < MAX_THREADS; i += 1) await registry.create({ ...room, title: `Room ${i}` });
    await expect(registry.create(room)).rejects.toBeInstanceOf(ThreadLimitError);
  });

  test('editing and removing; a check that throws stops the change', async () => {
    const registry = await open();
    await registry.create(room);
    const edited = await registry.update('g-redacao', { title: 'Redação 2', botIds: ['pauteiro'], defaultBotId: 'pauteiro' });
    expect(edited).toEqual({ id: 'g-redacao', title: 'Redação 2', botIds: ['pauteiro'], defaultBotId: 'pauteiro' });
    await expect(registry.update('nope', room)).rejects.toBeInstanceOf(UnknownThreadError);
    await expect(registry.remove('nope')).rejects.toBeInstanceOf(UnknownThreadError);
    const busy = () => {
      throw new Error('busy');
    };
    await expect(registry.update('g-redacao', room, busy)).rejects.toThrow('busy');
    await expect(registry.remove('g-redacao', busy)).rejects.toThrow('busy');
    expect(registry.get('g-redacao')).toEqual(edited);
    await registry.remove('g-redacao');
    expect((await open()).list()).toEqual([]);
  });

  test('a bot that is gone leaves every thread; the first member left becomes the default', async () => {
    const registry = await open();
    await registry.create(room);
    await registry.create({ title: 'Solo', botIds: ['redator'], defaultBotId: 'redator' });
    await registry.create({ title: 'Other', botIds: ['pauteiro'], defaultBotId: 'pauteiro' });
    const changed = await registry.forgetBot('redator');
    expect(changed.map((t) => t.id)).toEqual(['g-redacao', 'g-solo']);
    expect(registry.get('g-redacao')).toMatchObject({ botIds: ['coletor'], defaultBotId: 'coletor' });
    expect(registry.get('g-solo')).toMatchObject({ botIds: [], defaultBotId: null });
    expect((await open()).get('g-solo')).toMatchObject({ botIds: [], defaultBotId: null });
    expect(await registry.forgetBot('nobody')).toEqual([]);
  });

  test('a file that cannot be read is set aside, said out loud, and the registry starts empty', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await writeFile(file, '{"version":1,"threads":[{"id":"dm-x"}]}');
    expect((await open()).list()).toEqual([]);
    expect(await readFile(`${file}.broken`, 'utf8')).toContain('dm-x');
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  test('changes are written whole: no temporary file is left', async () => {
    const registry = await open();
    await Promise.all([registry.create(room), registry.create({ ...room, title: 'B' }), registry.create({ ...room, title: 'C' })]);
    expect((await readdir(dir)).sort()).toEqual(['threads.json']);
    expect(registry.list().map((t) => t.id)).toEqual(['g-redacao', 'g-b', 'g-c']);
  });
});
