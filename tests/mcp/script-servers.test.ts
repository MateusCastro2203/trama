import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { killServers, startServer } from './client.ts';

let dir: string;
const ws = () => join(dir, 'workspace');
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'trama-script-mcp-'));
});
afterEach(async () => {
  killServers();
  await rm(dir, { recursive: true, force: true });
});

describe('files', () => {
  const start = () => startServer('files.mjs', { FILES_DIR: ws() });

  test('write creates folders on the way; list shows files and folders; read gives numbered lines', async () => {
    const server = start();
    expect(await server.toolNames()).toEqual(['list_folder', 'read_file', 'write_file', 'edit_file', 'delete_file']);
    expect((await server.call('list_folder')).text).toBe('(empty)');
    expect((await server.call('write_file', { path: 'scripts/hello.py', text: 'a = 1\nprint(a)\n' })).isError).toBe(false);
    expect((await server.call('list_folder')).text).toBe('scripts/');
    expect((await server.call('list_folder', { path: 'scripts' })).text).toBe('hello.py');
    expect((await server.call('read_file', { path: 'scripts/hello.py' })).text).toBe('1\ta = 1\n2\tprint(a)');
    expect(await readFile(join(ws(), 'scripts/hello.py'), 'utf8')).toBe('a = 1\nprint(a)\n');
  });

  test('read can start at a line and take some lines, and says when there is more', async () => {
    const server = start();
    await server.call('write_file', { path: 'n.txt', text: Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join('\n') });
    expect((await server.call('read_file', { path: 'n.txt', from_line: 4, lines: 2 })).text).toBe('4\tl4\n5\tl5\n[5 more lines; call again with from_line: 6]');
  });

  test('edit replaces one exact piece of text; a piece that is missing or found twice changes nothing', async () => {
    const server = start();
    await server.call('write_file', { path: 'a.txt', text: 'one two one' });
    expect((await server.call('edit_file', { path: 'a.txt', old_text: 'two', new_text: '2' })).isError).toBe(false);
    expect(await readFile(join(ws(), 'a.txt'), 'utf8')).toBe('one 2 one');
    expect((await server.call('edit_file', { path: 'a.txt', old_text: 'one', new_text: '1' })).text).toMatch(/2 times/);
    expect((await server.call('edit_file', { path: 'a.txt', old_text: 'nine', new_text: '9' })).isError).toBe(true);
    expect((await server.call('edit_file', { path: 'a.txt', old_text: '', new_text: 'x' })).isError).toBe(true);
    expect((await server.call('edit_file', { path: 'a.txt', old_text: '$&', new_text: '$&$&' })).isError).toBe(true);
    expect(await readFile(join(ws(), 'a.txt'), 'utf8')).toBe('one 2 one');
    await server.call('edit_file', { path: 'a.txt', old_text: '2', new_text: '$& and $1' });
    expect(await readFile(join(ws(), 'a.txt'), 'utf8')).toBe('one $& and $1 one');
  });

  test('delete removes a file, not a folder', async () => {
    const server = start();
    await server.call('write_file', { path: 'd/a.txt', text: 'x' });
    expect((await server.call('delete_file', { path: 'd' })).isError).toBe(true);
    expect((await server.call('delete_file', { path: 'd/a.txt' })).isError).toBe(false);
    expect(await readdir(join(ws(), 'd'))).toEqual([]);
  });

  test.each(['../out.txt', '/etc/hosts', 'a/../../out.txt', './a.txt', 'a//b.txt', '.hidden', 'a/.git/config', '~/x', 'a\\b', '', 'a\0b', 'x/'.repeat(12) + 'f.txt', 'a b/c.txt '])('a path that is not a plain relative one (%j) is refused everywhere', async (path) => {
    const server = start();
    for (const tool of ['read_file', 'write_file', 'edit_file', 'delete_file']) expect((await server.call(tool, { path, text: 'x', old_text: 'a', new_text: 'b' })).isError, tool).toBe(true);
    expect(await readdir(dir)).toEqual(['workspace']);
    expect(await readdir(ws())).toEqual([]);
  });

  test('a link is never followed: not a linked file, not a linked folder on the way, and it is not listed as a file', async () => {
    await mkdir(join(dir, 'outside'));
    await writeFile(join(dir, 'outside/secret.txt'), 'SECRET');
    await mkdir(ws());
    await symlink(join(dir, 'outside'), join(ws(), 'linkdir'));
    await symlink(join(dir, 'outside/secret.txt'), join(ws(), 'link.txt'));
    const server = start();
    for (const path of ['link.txt', 'linkdir/secret.txt', 'linkdir/new.txt']) {
      for (const tool of ['read_file', 'write_file', 'edit_file', 'delete_file']) expect((await server.call(tool, { path, text: 'changed', old_text: 'SECRET', new_text: 'x' })).isError, `${tool} ${path}`).toBe(true);
    }
    expect((await server.call('list_folder', { path: 'linkdir' })).isError).toBe(true);
    expect((await server.call('list_folder')).text).toBe('(empty)');
    expect(await readFile(join(dir, 'outside/secret.txt'), 'utf8')).toBe('SECRET');
    expect(await readdir(join(dir, 'outside'))).toEqual(['secret.txt']);
  });

  test('a text that is too long, a file that is too large and a file that is not text are refused', async () => {
    const server = start();
    expect((await server.call('write_file', { path: 'big.txt', text: 'x'.repeat(1_000_001) })).isError).toBe(true);
    await mkdir(ws(), { recursive: true });
    await writeFile(join(ws(), 'huge.txt'), 'x'.repeat(5_000_001));
    await writeFile(join(ws(), 'bin.dat'), Buffer.from([0x00, 0x01, 0x02, 0xff]));
    expect((await server.call('read_file', { path: 'huge.txt' })).isError).toBe(true);
    expect((await server.call('read_file', { path: 'bin.dat' })).text).toMatch(/not text/);
    expect(await readdir(ws())).toEqual(['bin.dat', 'huge.txt']);
  });

  test('two edits of one file at the same time both land', async () => {
    const server = start();
    await server.call('write_file', { path: 'two.txt', text: 'AAA BBB' });
    const answers = await Promise.all([server.call('edit_file', { path: 'two.txt', old_text: 'AAA', new_text: 'first' }), server.call('edit_file', { path: 'two.txt', old_text: 'BBB', new_text: 'second' })]);
    expect(answers.map((answer) => answer.isError)).toEqual([false, false]);
    expect((await server.call('read_file', { path: 'two.txt' })).text).toContain('first second');
  });
});

describe('shell', () => {
  const start = (env: Record<string, string> = {}) => startServer('shell.mjs', { SHELL_DIR: ws(), HOME: dir, ...env });

  test('a command runs in the workspace by default and answers with its exit code and what it printed', async () => {
    const server = start();
    expect(await server.toolNames()).toEqual(['run_command']);
    // A real model gave its own working folder as cwd, and the script it had just written was not there.
    const [tool] = (await server.request('tools/list')).result.tools as { description: string; inputSchema: { properties: { cwd: { description: string } } } }[];
    expect(tool!.inputSchema.properties.cwd.description).toMatch(/Leave it out/);
    expect(tool!.inputSchema.properties.cwd.description).toMatch(/not your own working folder/);
    const answer = await server.call('run_command', { command: 'echo out; echo err 1>&2; pwd; exit 3' });
    expect(answer.isError).toBe(false);
    const lines = answer.text.split('\n');
    expect(lines[0]).toBe('exit code 3');
    // The two streams arrive in no fixed order between them.
    expect(lines.slice(1).filter((line) => !line.endsWith('workspace')).sort()).toEqual(['err', 'out']);
    expect(lines.filter((line) => line.endsWith('/workspace'))).toHaveLength(1);
  });

  test('pipes, variables and several lines work: it is a real shell, and that is the point', async () => {
    const answer = await start().call('run_command', { command: 'X=5\nprintf "a\\nb\\n" | wc -l | tr -d " "\necho $((X * 2))' });
    expect(answer.text).toBe('exit code 0\n2\n10');
  });

  test('cwd picks another folder; one that does not exist or is not absolute is refused before anything runs', async () => {
    const server = start();
    await mkdir(join(dir, 'other'));
    expect((await server.call('run_command', { command: 'pwd', cwd: join(dir, 'other') })).text).toMatch(/other$/);
    expect((await server.call('run_command', { command: 'touch ran', cwd: join(dir, 'missing') })).isError).toBe(true);
    expect((await server.call('run_command', { command: 'touch ran', cwd: 'other' })).isError).toBe(true);
    expect(await readdir(ws())).toEqual([]);
  });

  test('a command that passes its time limit is stopped, with everything it started', async () => {
    const server = start();
    const began = Date.now();
    const answer = await server.call('run_command', { command: '(sleep 31.7; touch late) & echo started; sleep 31.7', timeout_seconds: 1 });
    expect(Date.now() - began).toBeLessThan(4_000);
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/^stopped after 1 s/);
    expect(answer.text).toContain('started');
    const { spawnSync } = await import('node:child_process');
    // pgrep leaves with 1 when nothing matches: neither the shell nor what it left in the background is alive.
    expect(spawnSync('pgrep', ['-f', 'sleep 31.7']).status).toBe(1);
  });

  test('a cancelled call stops the command', async () => {
    const server = start();
    const pending = server.request('tools/call', { name: 'run_command', arguments: { command: 'sleep 30; touch done' } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    // The id the test client gave that request is 1: it is the first one sent.
    await server.notify('notifications/cancelled', { requestId: 1 });
    const reply = await pending;
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toMatch(/^cancelled/);
    expect(await readdir(ws())).toEqual([]);
  });

  test('long output keeps its start and its end', async () => {
    const answer = await start().call('run_command', { command: 'echo FIRST; for i in $(seq 1 20000); do echo line$i; done; echo LAST' });
    expect(answer.text.length).toBeLessThan(32_000);
    expect(answer.text).toContain('FIRST');
    expect(answer.text).toMatch(/LAST$/);
    expect(answer.text).toMatch(/\[\d+ characters left out\]/);
  });

  test('the variable that makes the app behave as Node does not reach the command', async () => {
    const answer = await start({ ELECTRON_RUN_AS_NODE: '1' }).call('run_command', { command: 'echo "${ELECTRON_RUN_AS_NODE:-unset}"' });
    expect(answer.text).toBe('exit code 0\nunset');
  });

  test.each([[{}], [{ command: '' }], [{ command: '   ' }], [{ command: 7 }], [{ command: 'x'.repeat(20_001) }], [{ command: 'echo a', timeout_seconds: 0 }], [{ command: 'echo a', timeout_seconds: 601 }], [{ command: 'echo a\0b' }]])('%j is refused', async (args) => {
    expect((await start().call('run_command', args)).isError).toBe(true);
  });

  test('a call too long to be shown whole in the approval card is refused and nothing runs: nobody approves what they cannot read', async () => {
    const server = start();
    const answer = await server.call('run_command', { command: `touch ran; echo ${'x'.repeat(1_900)}` });
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/write_file/);
    // The card shows the arguments as JSON: what counts is that text, extra fields and escapes included.
    expect((await server.call('run_command', { command: 'touch ran', note: 'n'.repeat(1_900) })).isError).toBe(true);
    expect((await server.call('run_command', { command: `touch ran; echo "${'\n'.repeat(1_000)}"` })).isError).toBe(true);
    expect(await readdir(ws())).toEqual([]);
    expect((await server.call('run_command', { command: `echo ${'y'.repeat(1_700)}` })).isError).toBe(false);
  });

  test('without SHELL_DIR it does not start', async () => {
    expect(await startServer('shell.mjs').exited).toBe(1);
  });
});
