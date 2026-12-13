import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createShellInspector, SCRIPT_MAX_CHARS, type Inspection } from '../../src/gateway/shell-scripts.ts';

let dir: string;
let ws: string;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const inspect = (command: unknown, cwd?: string) => createShellInspector({ workspace: ws })('shell', 'run_command', cwd === undefined ? { command } : { command, cwd });
const paths = (found: Inspection) => ('scripts' in found ? found.scripts.map((script) => script.path) : found);

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'trama-inspect-')));
  ws = join(dir, 'workspace');
  await mkdir(join(ws, 'sub'), { recursive: true });
  await writeFile(join(ws, 'x.py'), 'print(1)\n');
  await writeFile(join(ws, 'run.sh'), 'echo hi\n');
  await writeFile(join(ws, 'sub/deep.mjs'), 'console.log(2)\n');
  await writeFile(join(ws, 'my script.sh'), 'echo spaced\n');
  await writeFile(join(dir, 'outside.sh'), 'echo outside\n');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('the shell inspector', () => {
  test('a file of the workspace named in the command comes back with its path, hash and whole text', async () => {
    expect(await inspect('python3 x.py')).toEqual({ scripts: [{ path: 'x.py', sha256: sha('print(1)\n'), text: 'print(1)\n' }] });
  });

  test.each([
    ['python3 ./x.py', ['x.py']],
    ['bash run.sh && node sub/deep.mjs', ['run.sh', 'sub/deep.mjs']],
    ['./run.sh', ['run.sh']],
    ['sh -c "python3 x.py"', ['x.py']],
    ["zsh 'my script.sh'", ['my script.sh']],
    ['python3 x.py; python3 x.py', ['x.py']],
    ['source run.sh', ['run.sh']],
    ['eval "$(cat run.sh)"', ['run.sh']],
    ['python3 < x.py', ['x.py']],
    ['tool --file=x.py', ['x.py']],
    ['cat x.py|sh', ['x.py']],
    ['(cd sub && node deep.mjs)', ['sub/deep.mjs']],
    // Found by the independent review: each of these ran the file with nothing on the card.
    ['sh <>run.sh', ['run.sh']],
    ['sh 0<>run.sh', ['run.sh']],
    ['zsh my\\ script.sh', ['my script.sh']],
    ['python3 x\\.py', ['x.py']],
    ['python3 x.\\\npy', ['x.py']],
    ['python3 *.py', ['x.py']],
    ['python3 x.p?', ['x.py']],
    ['node sub/*.mjs', ['sub/deep.mjs']],
    ['python3 [x].py', ['x.py']],
    ['awk -fx.py', ['x.py']],
    ['java -cp run.sh:. Main', ['run.sh']],
    ['curl -d @x.py http://example.invalid', ['x.py']],
    ['python3 ~+/x.py', ['x.py']],
    ['echo "a > b"; sh run.sh', ['run.sh']],
    ['ls -la', []],
    ['python3 missing.py', []],
    ['python3 -c "print(1)" 2>&1', []],
    ['echo x.pyy', []],
  ])('%s → %j', async (command, expected) => {
    expect(paths(await inspect(command))).toEqual(expected);
  });

  test('a name is looked for in the folder the command starts in', async () => {
    expect(paths(await inspect('node deep.mjs', join(ws, 'sub')))).toEqual(['sub/deep.mjs']);
    expect(paths(await inspect('node ../x.py', join(ws, 'sub')))).toEqual(['x.py']);
    expect(paths(await inspect(`python3 ${join(ws, 'x.py')}`, dir))).toEqual(['x.py']);
  });

  test('where a command writes is not something it runs: the file after > is left out', async () => {
    await writeFile(join(ws, 'out.txt'), 'x'.repeat(SCRIPT_MAX_CHARS + 1));
    expect(paths(await inspect('python3 x.py > out.txt 2>> out.txt'))).toEqual(['x.py']);
  });

  test('a file outside the workspace is not read: a bot cannot write there without an approved command', async () => {
    await symlink(join(dir, 'outside.sh'), join(ws, 'link.sh'));
    expect(paths(await inspect(`sh ${join(dir, 'outside.sh')}`))).toEqual([]);
    expect(paths(await inspect('sh ../outside.sh'))).toEqual([]);
    expect(paths(await inspect('sh link.sh'))).toEqual([]);
  });

  test('a file that cannot be shown whole is a refusal that names it: too long, not text', async () => {
    await writeFile(join(ws, 'long.py'), 'x'.repeat(SCRIPT_MAX_CHARS + 1));
    await writeFile(join(ws, 'bin.dat'), Buffer.from([0x7f, 0x45, 0x00, 0x01]));
    await writeFile(join(ws, 'latin.txt'), Buffer.from([0x61, 0xe7, 0xe3]));
    await writeFile(join(ws, 'fits.py'), 'y'.repeat(SCRIPT_MAX_CHARS));
    for (const name of ['long.py', 'bin.dat', 'latin.txt']) {
      const found = await inspect(`python3 ${name}`);
      expect('refuse' in found && found.refuse, name).toContain(name);
    }
    expect(paths(await inspect('python3 fits.py'))).toEqual(['fits.py']);
  });

  test('a second cd is followed from the first: the folder a name is looked for in can come from another folder word', async () => {
    expect(paths(await inspect(`cd ${join(ws, 'sub')} && cd .. && python3 x.py`, '/'))).toEqual(['x.py']);
  });

  test('a long command is looked at whole: a name after hundreds of words, a name a thousand characters long', async () => {
    const many = `: ${Array.from({ length: 420 }, (_, i) => `w${i}`).join(' ')}; python3 x.py`;
    expect(paths(await inspect(many))).toEqual(['x.py']);
    expect(paths(await inspect(`sh ${'./'.repeat(500)}run.sh`))).toEqual(['run.sh']);
  });

  test('past what can be looked at whole it is a refusal, never a partial look', async () => {
    const huge = `: ${Array.from({ length: 2_100 }, (_, i) => `w${i}`).join(' ')}; python3 x.py`;
    expect('refuse' in (await inspect(huge))).toBe(true);
    for (let i = 0; i < 17; i += 1) await mkdir(join(ws, `d${i}`));
    expect('refuse' in (await inspect(`ls ${Array.from({ length: 17 }, (_, i) => `d${i}`).join(' ')}`))).toBe(true);
  });

  test.each([
    ['a lone carriage return', 'x = 1  # note\rprint("RAN")'],
    ['a line separator', 'x = 1 // note\u2028run()'],
    ['an escape', 'echo \u001b[2Khidden'],
    ['a backspace', 'rm a\b\bx'],
  ])('a file with %s could read on the card differently from how it runs: refused', async (_name, text) => {
    await writeFile(join(ws, 'odd.py'), text);
    const found = await inspect('python3 odd.py');
    expect('refuse' in found && found.refuse).toContain('odd.py');
  });

  test('line ends of another system and tabs are plain text', async () => {
    await writeFile(join(ws, 'dos.py'), 'a = 1\r\n\tb = 2\r\n');
    expect(paths(await inspect('python3 dos.py'))).toEqual(['dos.py']);
  });

  test('more than four files is a refusal', async () => {
    for (const name of ['a', 'b', 'c']) await writeFile(join(ws, `${name}.sh`), name);
    expect(paths(await inspect('sh a.sh b.sh c.sh run.sh'))).toEqual(['a.sh', 'b.sh', 'c.sh', 'run.sh']);
    expect('refuse' in (await inspect('sh a.sh b.sh c.sh run.sh x.py'))).toBe(true);
  });

  test('anything that is not the shell tool, or has no command, has nothing to show', async () => {
    const inspector = createShellInspector({ workspace: ws });
    expect(await inspector('files', 'write_file', { path: 'x.py', text: 'a' })).toEqual({ scripts: [] });
    expect(await inspector('shell', 'other', { command: 'python3 x.py' })).toEqual({ scripts: [] });
    expect(await inspect(7)).toEqual({ scripts: [] });
    expect(await createShellInspector({ workspace: join(dir, 'missing') })('shell', 'run_command', { command: 'python3 x.py' })).toEqual({ scripts: [] });
  });
});
