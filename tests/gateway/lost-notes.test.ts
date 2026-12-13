import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createLostNoteInspector, eachInspector } from '../../src/gateway/lost-notes.ts';
import { SCRIPT_MAX_CHARS } from '../../src/gateway/shell-scripts.ts';

let dir: string;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const inspect = (tool: string, args: unknown) => createLostNoteInspector({ folder: join(dir, 'notebook') })('notebook', tool, args);

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'trama-lost-')));
  await mkdir(join(dir, 'notebook'));
  await writeFile(join(dir, 'notebook/diario.md'), 'o que eu escrevi\n');
  await writeFile(join(dir, 'secret.md'), 'outside');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('what a call would destroy is shown before the person is asked', () => {
  test.each(['replace_note', 'delete_note'])('%s: the note as it is now, whole, marked as what is lost', async (tool) => {
    expect(await inspect(tool, { name: 'diario.md', text: 'novo' })).toEqual({ scripts: [{ path: 'diario.md', sha256: sha('o que eu escrevi\n'), text: 'o que eu escrevi\n', use: 'lost' }] });
  });

  test('an empty note is shown too: the person sees there is nothing to lose', async () => {
    await writeFile(join(dir, 'notebook/vazia.md'), '');
    expect(await inspect('delete_note', { name: 'vazia.md' })).toEqual({ scripts: [{ path: 'vazia.md', sha256: sha(''), text: '', use: 'lost' }] });
  });

  test('a note too long to be shown whole is a refusal that names it and says the person can do it', async () => {
    await writeFile(join(dir, 'notebook/longa.md'), 'x'.repeat(SCRIPT_MAX_CHARS + 1));
    const found = await inspect('replace_note', { name: 'longa.md', text: 'a' });
    expect('refuse' in found && found.refuse).toMatch(/longa\.md/);
  });

  test('nothing to show: a note that is not there, a name the connector refuses, a link, another tool, another server', async () => {
    await symlink(join(dir, 'secret.md'), join(dir, 'notebook/link.md'));
    for (const name of ['nada.md', '../secret.md', '/etc/hosts', 'link.md', '.oculta.md', 7, undefined]) {
      expect(await inspect('replace_note', { name, text: 'a' }), String(name)).toEqual({ scripts: [] });
    }
    expect(await inspect('write_note', { name: 'diario.md', text: 'a' })).toEqual({ scripts: [] });
    expect(await inspect('append_note', { name: 'diario.md', text: 'a' })).toEqual({ scripts: [] });
    expect(await createLostNoteInspector({ folder: join(dir, 'notebook') })('files', 'delete_note', { name: 'diario.md' })).toEqual({ scripts: [] });
    expect(await createLostNoteInspector({ folder: join(dir, 'missing') })('notebook', 'delete_note', { name: 'diario.md' })).toEqual({ scripts: [] });
  });
});

describe('eachInspector', () => {
  const script = { path: 'a', sha256: 'a'.repeat(64), text: '' };
  test('puts together what each one found; one refusal is the answer', async () => {
    const both = eachInspector(async () => ({ scripts: [script] }), async () => ({ scripts: [{ ...script, path: 'b' }] }));
    expect(await both('s', 't', {})).toEqual({ scripts: [script, { ...script, path: 'b' }] });
    const refused = eachInspector(async () => ({ scripts: [script] }), async () => ({ refuse: 'no' }));
    expect(await refused('s', 't', {})).toEqual({ refuse: 'no' });
  });
});
