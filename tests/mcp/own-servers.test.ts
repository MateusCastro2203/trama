import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { fakeBins, killServers, startServer } from './client.ts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'trama-own-mcp-'));
});
afterEach(async () => {
  killServers();
  await rm(dir, { recursive: true, force: true });
});

describe('every own server', () => {
  const servers: [string, Record<string, string>][] = [
    ['notebook.mjs', { NOTEBOOK_DIR: 'nb' }],
    ['tasks.mjs', { TASKS_FILE: 'tasks.json' }],
    ['clock.mjs', {}],
    ['clipboard.mjs', {}],
    ['notify.mjs', {}],
    ['open.mjs', {}],
    ['tables.mjs', { TABLES_DIR: 'tables' }],
    ['git.mjs', {}],
    ['web.mjs', {}],
  ];
  test.each(servers)('%s answers initialize, lists tools with a schema each, and refuses an unknown tool as an error result', async (file, env) => {
    const server = startServer(file, Object.fromEntries(Object.entries(env).map(([key, value]) => [key, join(dir, value)])));
    const init = await server.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
    const { tools } = (await server.request('tools/list')).result;
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-z_]+$/);
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema.type).toBe('object');
    }
    expect((await server.call('no_such_tool')).isError).toBe(true);
    expect((await server.request('nope')).error?.code).toBe(-32601);
  });
});

describe('the built-in catalog', () => {
  test('every entry starts from its own command, arguments and variables, keeps its files inside the data folder, and only makes real tools ask', async () => {
    const { loadMcpCatalog } = await import('../../src/registry/mcp-catalog.ts');
    const { spawn } = await import('node:child_process');
    const { createInterface } = await import('node:readline');
    const home = join(dir, 'home');
    await mkdir(home);
    const root = join(import.meta.dirname, '../..');
    const catalog = await loadMcpCatalog(join(root, 'config/mcp-servers.json'), root, undefined, home);
    expect(Object.keys(catalog)).toEqual(['notes', 'notebook', 'tasks', 'clock', 'clipboard', 'notify', 'open', 'tables', 'git', 'web', 'files', 'shell']);
    for (const entry of Object.values(catalog)) {
      for (const [key, value] of Object.entries(entry.env)) {
        if (key !== 'NOTES_DIR') expect(value.startsWith(home + '/'), `${entry.name} ${key}`).toBe(true);
      }
      const proc = spawn(entry.command, entry.args, { env: { PATH: process.env.PATH ?? '', ...entry.env }, stdio: ['pipe', 'pipe', 'inherit'] });
      try {
        const line = new Promise<string>((resolve, reject) => {
          createInterface({ input: proc.stdout! }).once('line', resolve);
          proc.once('exit', () => reject(new Error(`${entry.name} left`)));
        });
        proc.stdin!.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
        const names = (JSON.parse(await line).result.tools as { name: string }[]).map((tool) => tool.name);
        for (const tool of entry.alwaysAsk ?? []) expect(names, `${entry.name} alwaysAsk`).toContain(tool);
      } finally {
        proc.kill('SIGKILL');
      }
    }
    // What can destroy, leave the app or expose what was copied is never left to a bot's own marks.
    expect(catalog.clipboard!.alwaysAsk).toEqual(['read_clipboard', 'write_clipboard']);
    expect(catalog.open!.alwaysAsk).toEqual(['open_in_system']);
    // Any address a bot chooses leaves the app; the Wikipedia search goes to one fixed place.
    expect(catalog.web!.alwaysAsk).toEqual(['fetch_page']);
    expect(catalog.notebook!.alwaysAsk).toEqual(['replace_note', 'delete_note']);
    expect(catalog.tasks!.alwaysAsk).toEqual(['remove_task']);
    expect(catalog.tables!.alwaysAsk).toEqual(['write_table']);
    expect(catalog.shell!.alwaysAsk).toEqual(['run_command']);
    expect(catalog.files!.alwaysAsk).toEqual(['delete_file']);
    expect(catalog.git!.alwaysAsk).toEqual(['git_status', 'git_log', 'git_diff']);
  });
});

describe('notebook', () => {
  const start = () => startServer('notebook.mjs', { NOTEBOOK_DIR: join(dir, 'nb') });

  test('the folder is created on first use; a note written is listed and read back', async () => {
    const server = start();
    expect((await server.call('list_notes')).text).toBe('');
    expect((await server.call('write_note', { name: 'ideias.md', text: 'primeira' })).isError).toBe(false);
    expect((await server.call('list_notes')).text).toBe('ideias.md');
    expect((await server.call('read_note', { name: 'ideias.md' })).text).toBe('primeira');
    expect(await readFile(join(dir, 'nb/ideias.md'), 'utf8')).toBe('primeira');
  });

  test('write_note only creates: a note that exists is not replaced, emptied or shortened without the person', async () => {
    const server = start();
    await server.call('write_note', { name: 'diario.md', text: 'meu texto' });
    for (const text of ['', 'outro']) {
      const answer = await server.call('write_note', { name: 'diario.md', text });
      expect(answer.isError).toBe(true);
      expect(answer.text).toMatch(/already exists/);
    }
    expect(await readFile(join(dir, 'nb/diario.md'), 'utf8')).toBe('meu texto');
    expect(await server.toolNames()).toEqual(['list_notes', 'read_note', 'write_note', 'append_note', 'replace_note', 'delete_note']);
  });

  test('replace_note replaces the whole text of a note that exists, and only of one that exists', async () => {
    const server = start();
    await server.call('write_note', { name: 'a.md', text: 'antes' });
    expect((await server.call('replace_note', { name: 'a.md', text: 'depois' })).isError).toBe(false);
    expect(await readFile(join(dir, 'nb/a.md'), 'utf8')).toBe('depois');
    expect((await server.call('replace_note', { name: 'nova.md', text: 'x' })).isError).toBe(true);
    expect(await readdir(join(dir, 'nb'))).toEqual(['a.md']);
  });

  test('append adds to the end, on a new line, and creates the note when missing', async () => {
    const server = start();
    await server.call('append_note', { name: 'log.md', text: 'um' });
    await server.call('append_note', { name: 'log.md', text: 'dois' });
    expect((await server.call('read_note', { name: 'log.md' })).text).toBe('um\ndois');
  });

  test('delete removes the note; a second delete is an error', async () => {
    const server = start();
    await server.call('write_note', { name: 'a.md', text: 'x' });
    expect((await server.call('delete_note', { name: 'a.md' })).isError).toBe(false);
    expect(await readdir(join(dir, 'nb'))).toEqual([]);
    expect((await server.call('delete_note', { name: 'a.md' })).isError).toBe(true);
  });

  test.each(['../fora.md', 'sub/a.md', '/etc/a.md', 'a.txt', '.oculto.md', '', 'a\0.md'])('a name that is not a plain note name (%j) is refused for write, read and delete', async (name) => {
    const server = start();
    for (const tool of ['write_note', 'append_note', 'read_note', 'delete_note']) expect((await server.call(tool, { name, text: 'x' })).isError).toBe(true);
    expect(await readdir(dir)).not.toContain('fora.md');
  });

  test('a link that leaves the folder is neither read, nor written through, nor listed', async () => {
    await mkdir(join(dir, 'nb'));
    await writeFile(join(dir, 'outside.md'), 'SECRET');
    await symlink(join(dir, 'outside.md'), join(dir, 'nb/link.md'));
    const server = start();
    expect((await server.call('read_note', { name: 'link.md' })).isError).toBe(true);
    expect((await server.call('write_note', { name: 'link.md', text: 'changed' })).isError).toBe(true);
    expect((await server.call('append_note', { name: 'link.md', text: 'changed' })).isError).toBe(true);
    expect((await server.call('list_notes')).text).toBe('');
    expect(await readFile(join(dir, 'outside.md'), 'utf8')).toBe('SECRET');
  });

  test('a text that is too long or not text is refused and nothing is written', async () => {
    const server = start();
    expect((await server.call('write_note', { name: 'a.md', text: 'x'.repeat(200_001) })).isError).toBe(true);
    expect((await server.call('write_note', { name: 'a.md', text: 5 })).isError).toBe(true);
    expect((await server.call('list_notes')).text).toBe('');
  });

  test('without NOTEBOOK_DIR it does not start', async () => {
    const server = startServer('notebook.mjs');
    expect(await server.exited).toBe(1);
  });
});

describe('tasks', () => {
  const file = () => join(dir, 'data/tasks.json');
  const start = () => startServer('tasks.mjs', { TASKS_FILE: file() });

  test('add, list, complete: ids count up and the file is private', async () => {
    const server = start();
    expect((await server.call('list_tasks')).text).toBe('no tasks');
    expect((await server.call('add_task', { title: 'Comprar pão', due: '2026-12-20' })).text).toContain('#1');
    await server.call('add_task', { title: 'Ligar' });
    expect((await server.call('list_tasks')).text).toBe('#1 [ ] Comprar pão (due 2026-12-20)\n#2 [ ] Ligar');
    expect((await server.call('complete_task', { id: 1 })).isError).toBe(false);
    expect((await server.call('list_tasks')).text).toBe('#1 [x] Comprar pão (due 2026-12-20)\n#2 [ ] Ligar');
    expect((await server.call('list_tasks', { status: 'open' })).text).toBe('#2 [ ] Ligar');
    expect((await server.call('list_tasks', { status: 'done' })).text).toBe('#1 [x] Comprar pão (due 2026-12-20)');
    expect((await stat(file())).mode & 0o777).toBe(0o600);
  });

  test('tasks survive a restart and a removed id is never given again', async () => {
    const first = start();
    await first.call('add_task', { title: 'a' });
    await first.call('add_task', { title: 'b' });
    expect((await first.call('remove_task', { id: 2 })).isError).toBe(false);
    killServers();
    const second = start();
    expect((await second.call('add_task', { title: 'c' })).text).toContain('#3');
    expect((await second.call('list_tasks')).text).toBe('#1 [ ] a\n#3 [ ] c');
  });

  test.each([
    ['add_task', { title: '' }],
    ['add_task', { title: 'x'.repeat(501) }],
    ['add_task', { title: 'a\nb' }],
    ['add_task', { title: 'ok', due: '20/12/2026' }],
    ['add_task', { title: 'ok', due: '2026-02-30' }],
    ['complete_task', { id: 99 }],
    ['complete_task', { id: '1' }],
    ['remove_task', { id: 99 }],
    ['list_tasks', { status: 'late' }],
  ])('%s with %j is an error and changes nothing', async (tool, args) => {
    const server = start();
    await server.call('add_task', { title: 'kept' });
    expect((await server.call(tool, args)).isError).toBe(true);
    expect((await server.call('list_tasks')).text).toBe('#1 [ ] kept');
  });

  test('a file that is not a task list is reported, never overwritten', async () => {
    await mkdir(join(dir, 'data'));
    await writeFile(file(), 'not json');
    const server = start();
    expect((await server.call('add_task', { title: 'a' })).isError).toBe(true);
    expect(await readFile(file(), 'utf8')).toBe('not json');
  });

  test('calls made together do not lose one another', async () => {
    const server = start();
    await Promise.all(Array.from({ length: 10 }, (_, i) => server.call('add_task', { title: `t${i}` })));
    expect((await server.call('list_tasks')).text.split('\n')).toHaveLength(10);
  });
});

describe('clock', () => {
  test('now gives the date, time, weekday and zone; a named zone is used; a bad zone is an error', async () => {
    const server = startServer('clock.mjs', { TZ: 'America/Sao_Paulo' });
    const here = (await server.call('now')).text;
    expect(here).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} \w+ \(America\/Sao_Paulo, UTC-03:00\)$/);
    expect((await server.call('now', { timezone: 'Asia/Tokyo' })).text).toMatch(/\(Asia\/Tokyo, UTC\+09:00\)$/);
    expect((await server.call('now', { timezone: 'Mars/Olympus' })).isError).toBe(true);
  });

  test('add_days counts calendar days, or working days skipping weekends, forwards and backwards', async () => {
    const server = startServer('clock.mjs');
    expect((await server.call('add_days', { date: '2026-12-11', days: 3 })).text).toBe('2026-12-14 Monday');
    expect((await server.call('add_days', { date: '2026-12-11', days: 1, working: true })).text).toBe('2026-12-14 Monday');
    expect((await server.call('add_days', { date: '2026-12-12', days: 1, working: true })).text).toBe('2026-12-14 Monday');
    expect((await server.call('add_days', { date: '2026-12-14', days: -1, working: true })).text).toBe('2026-12-11 Friday');
    expect((await server.call('add_days', { date: '2026-12-11', days: 10, working: true })).text).toBe('2026-12-25 Friday');
    expect((await server.call('add_days', { date: '2028-02-28', days: 1 })).text).toBe('2028-02-29 Tuesday');
    expect((await server.call('add_days', { date: '2026-12-12', days: 0, working: true })).text).toBe('2026-12-12 Saturday');
  });

  test('days_between counts from the first date to the second, negative when it is earlier', async () => {
    const server = startServer('clock.mjs');
    expect((await server.call('days_between', { from: '2026-12-11', to: '2026-12-25' })).text).toBe('14 days');
    expect((await server.call('days_between', { from: '2026-12-11', to: '2026-12-25', working: true })).text).toBe('10 working days');
    expect((await server.call('days_between', { from: '2026-12-25', to: '2026-12-11' })).text).toBe('-14 days');
    expect((await server.call('days_between', { from: '2026-12-25', to: '2026-12-11', working: true })).text).toBe('-10 working days');
    expect((await server.call('days_between', { from: '2026-12-12', to: '2026-12-13', working: true })).text).toBe('0 working days');
    expect((await server.call('days_between', { from: '2026-12-11', to: '2026-12-11' })).text).toBe('0 days');
  });

  test.each([
    ['add_days', { date: '2026-13-01', days: 1 }],
    ['add_days', { date: '2026-12-11', days: 1.5 }],
    ['add_days', { date: '2026-12-11', days: 100_001 }],
    ['add_days', { date: '11/12/2026', days: 1 }],
    ['days_between', { from: '2026-12-11' }],
    ['days_between', { from: '2026-02-30', to: '2026-03-01' }],
  ])('%s with %j is an error', async (tool, args) => {
    expect((await startServer('clock.mjs').call(tool, args)).isError).toBe(true);
  });
});

describe('clipboard', () => {
  test('read gives what the system program printed; write hands it the text, as given', async () => {
    const bin = await fakeBins(dir, { pbpaste: 'copied text', pbcopy: '' });
    const server = startServer('clipboard.mjs', { SYSTEM_BIN_DIR: bin });
    expect((await server.call('read_clipboard')).text).toBe('copied text');
    expect((await server.call('write_clipboard', { text: 'olá; $(rm -rf x) `y`\n2' })).isError).toBe(false);
    expect(await readFile(join(dir, 'pbcopy.in'), 'utf8')).toBe('olá; $(rm -rf x) `y`\n2');
    expect(await readFile(join(dir, 'pbcopy.args'), 'utf8')).toBe('');
  });

  test('where the system program does not exist, both tools say so as an error', async () => {
    const server = startServer('clipboard.mjs', { SYSTEM_BIN_DIR: join(dir, 'nowhere') });
    expect((await server.call('read_clipboard')).isError).toBe(true);
    expect((await server.call('write_clipboard', { text: 'a' })).isError).toBe(true);
  });

  test('a text that is too long or not text is not written', async () => {
    const bin = await fakeBins(dir, { pbcopy: '' });
    const server = startServer('clipboard.mjs', { SYSTEM_BIN_DIR: bin });
    expect((await server.call('write_clipboard', { text: 'x'.repeat(100_001) })).isError).toBe(true);
    expect((await server.call('write_clipboard', {})).isError).toBe(true);
    expect(await readdir(dir)).toEqual(['bin']);
  });

  test('a long clipboard is cut, and the answer says so', async () => {
    const bin = await fakeBins(dir, { pbpaste: 'y'.repeat(30_000) });
    const { text } = await startServer('clipboard.mjs', { SYSTEM_BIN_DIR: bin }).call('read_clipboard');
    expect(text.length).toBeLessThan(21_000);
    expect(text).toContain('[cut');
  });
});

describe('notify', () => {
  test('the message and title reach the system as arguments, never inside the script', async () => {
    const bin = await fakeBins(dir, { osascript: '' });
    const server = startServer('notify.mjs', { SYSTEM_BIN_DIR: bin });
    const message = 'Pronto" with title "x" & do shell script "id"';
    expect((await server.call('show_notice', { message, title: 'Relatório' })).isError).toBe(false);
    const args = (await readFile(join(dir, 'osascript.args'), 'utf8')).trimEnd().split('\n');
    expect(args.slice(-2)).toEqual([message, 'Relatório']);
    expect(args.slice(0, -2).join(' ')).not.toContain('Pronto');
  });

  test('no title means "Trama"; line breaks in the message become spaces', async () => {
    const bin = await fakeBins(dir, { osascript: '' });
    await startServer('notify.mjs', { SYSTEM_BIN_DIR: bin }).call('show_notice', { message: 'a\nb' });
    expect((await readFile(join(dir, 'osascript.args'), 'utf8')).trimEnd().split('\n').slice(-2)).toEqual(['a b', 'Trama']);
  });

  test.each([[{}], [{ message: '' }], [{ message: 'x'.repeat(301) }], [{ message: 'ok', title: 'x'.repeat(61) }], [{ message: 7 }]])('%j is refused and nothing is shown', async (args) => {
    const bin = await fakeBins(dir, { osascript: '' });
    expect((await startServer('notify.mjs', { SYSTEM_BIN_DIR: bin }).call('show_notice', args)).isError).toBe(true);
    expect(await readdir(dir)).toEqual(['bin']);
  });
});

describe('open', () => {
  const start = async () => startServer('open.mjs', { SYSTEM_BIN_DIR: await fakeBins(dir, { open: '' }) });
  const opened = async () => (await readFile(join(dir, 'open.args'), 'utf8')).trimEnd().split('\n');

  test('a web address is handed to the system after "--"', async () => {
    const server = await start();
    expect((await server.call('open_in_system', { target: 'https://example.com/a?b=1' })).isError).toBe(false);
    expect(await opened()).toEqual(['--', 'https://example.com/a?b=1']);
  });

  test('a plain file or a folder is opened by its real path', async () => {
    await writeFile(join(dir, 'doc.txt'), 'x');
    const server = await start();
    expect((await server.call('open_in_system', { target: join(dir, 'doc.txt') })).isError).toBe(false);
    expect((await opened())[1]).toMatch(/doc\.txt$/);
    expect((await server.call('open_in_system', { target: dir })).isError).toBe(false);
  });

  test('what would run a program is refused: an executable file, an app, a script, a link to one', async () => {
    await writeFile(join(dir, 'run'), '#!/bin/sh\n');
    await chmod(join(dir, 'run'), 0o755);
    await writeFile(join(dir, 'a.command'), 'x');
    await writeFile(join(dir, 'b.sh'), 'x');
    await mkdir(join(dir, 'Fake.app'));
    await symlink(join(dir, 'run'), join(dir, 'link.txt'));
    const server = await start();
    for (const name of ['run', 'a.command', 'b.sh', 'Fake.app', 'link.txt']) expect((await server.call('open_in_system', { target: join(dir, name) })).isError, name).toBe(true);
    expect(await readdir(dir)).not.toContain('open.args');
  });

  test.each(['file:///etc/hosts', 'javascript:alert(1)', 'x-apple.systempreferences:', 'ssh://host', 'relative/path.txt', '-a Calculator', '', 'https://', '/does/not/exist.txt'])('%j is refused', async (target) => {
    const server = await start();
    expect((await server.call('open_in_system', { target })).isError).toBe(true);
    expect(await readdir(dir)).not.toContain('open.args');
  });
});

describe('tables', () => {
  const tables = () => join(dir, 'tables');
  const start = () => startServer('tables.mjs', { TABLES_DIR: tables() });
  const sales = 'mes;produto;valor\njan;"Pão; doce";1.234,50\njan;Café;10\nfev;Café;"12,5"\n';
  beforeEach(async () => {
    await mkdir(tables());
    await writeFile(join(tables(), 'vendas.csv'), sales);
  });

  test('list names the tables; describe gives columns and the number of rows', async () => {
    const server = start();
    expect((await server.call('list_tables')).text).toBe('vendas.csv');
    expect((await server.call('describe_table', { name: 'vendas.csv' })).text).toBe('3 rows\ncolumns: mes, produto, valor');
  });

  test('read gives rows as JSON, with limit and offset, quoted fields kept whole', async () => {
    const server = start();
    const page = JSON.parse((await server.call('read_rows', { name: 'vendas.csv', limit: 2 })).text);
    expect(page).toEqual({ total: 3, rows: [{ mes: 'jan', produto: 'Pão; doce', valor: '1.234,50' }, { mes: 'jan', produto: 'Café', valor: '10' }] });
    expect(JSON.parse((await server.call('read_rows', { name: 'vendas.csv', offset: 2 })).text).rows).toEqual([{ mes: 'fev', produto: 'Café', valor: '12,5' }]);
  });

  test('read with a filter keeps the rows that match: text equality, contains, and number comparison', async () => {
    const server = start();
    const rows = async (where: unknown) => JSON.parse((await server.call('read_rows', { name: 'vendas.csv', where })).text).rows.map((row: { valor: string }) => row.valor);
    expect(await rows({ column: 'produto', is: 'Café' })).toEqual(['10', '12,5']);
    expect(await rows({ column: 'produto', contains: 'doce' })).toEqual(['1.234,50']);
    expect(await rows({ column: 'valor', above: 11 })).toEqual(['1.234,50', '12,5']);
    expect(await rows({ column: 'valor', below: 11 })).toEqual(['10']);
  });

  test('sum adds a column, reading 1.234,50 and 12.5 alike, whole or by group', async () => {
    const server = start();
    expect((await server.call('sum_column', { name: 'vendas.csv', column: 'valor' })).text).toBe('sum of valor: 1257 (3 rows, 0 not numbers)');
    expect((await server.call('sum_column', { name: 'vendas.csv', column: 'valor', by: 'mes' })).text).toBe('jan: 1244.5\nfev: 12.5\n(3 rows, 0 not numbers)');
    expect((await server.call('sum_column', { name: 'vendas.csv', column: 'produto' })).text).toBe('sum of produto: 0 (3 rows, 3 not numbers)');
  });

  test('a comma-separated file with CRLF and doubled quotes is read too', async () => {
    await writeFile(join(tables(), 'en.csv'), 'name,note\r\n"Doe, Jane","said ""hi"""\r\nBob,\r\n');
    const page = JSON.parse((await start().call('read_rows', { name: 'en.csv' })).text);
    expect(page.rows).toEqual([{ name: 'Doe, Jane', note: 'said "hi"' }, { name: 'Bob', note: '' }]);
  });

  test('write creates a table that reads back the same, quoting what needs it', async () => {
    const server = start();
    const rows = [['a,b', 'line\nbreak'], ['say "x"', '']];
    expect((await server.call('write_table', { name: 'novo.csv', columns: ['um', 'dois'], rows })).isError).toBe(false);
    expect(JSON.parse((await server.call('read_rows', { name: 'novo.csv' })).text).rows).toEqual([{ um: 'a,b', dois: 'line\nbreak' }, { um: 'say "x"', dois: '' }]);
  });

  test.each([
    ['read_rows', { name: '../vendas.csv' }],
    ['read_rows', { name: 'nope.csv' }],
    ['read_rows', { name: 'vendas.txt' }],
    ['read_rows', { name: 'vendas.csv', where: { column: 'nope', is: 'x' } }],
    ['read_rows', { name: 'vendas.csv', where: { column: 'valor' } }],
    ['read_rows', { name: 'vendas.csv', limit: 0 }],
    ['sum_column', { name: 'vendas.csv', column: 'nope' }],
    ['sum_column', { name: 'vendas.csv', column: 'valor', by: 'nope' }],
    ['write_table', { name: 'sub/x.csv', columns: ['a'], rows: [] }],
    ['write_table', { name: 'x.csv', columns: [], rows: [] }],
    ['write_table', { name: 'x.csv', columns: ['a', 'a'], rows: [] }],
    ['write_table', { name: 'x.csv', columns: ['a'], rows: [['1', '2']] }],
    ['write_table', { name: 'x.csv', columns: ['a'], rows: [[1]] }],
  ])('%s with %j is an error and writes nothing', async (tool, args) => {
    expect((await start().call(tool, args)).isError).toBe(true);
    expect(await readdir(tables())).toEqual(['vendas.csv']);
    expect(await readdir(dir)).toEqual(['tables']);
  });

  test('a link that leaves the folder is not read and not written through', async () => {
    await writeFile(join(dir, 'outside.csv'), 'secret\n1\n');
    await symlink(join(dir, 'outside.csv'), join(tables(), 'link.csv'));
    const server = start();
    expect((await server.call('read_rows', { name: 'link.csv' })).isError).toBe(true);
    expect((await server.call('write_table', { name: 'link.csv', columns: ['a'], rows: [] })).isError).toBe(true);
    expect((await server.call('list_tables')).text).toBe('vendas.csv');
    expect(await readFile(join(dir, 'outside.csv'), 'utf8')).toBe('secret\n1\n');
  });
});

describe('git', () => {
  const repo = () => join(dir, 'repo');
  const git = async (...args: string[]) => {
    const { execFileSync } = await import('node:child_process');
    return execFileSync('git', ['-C', repo(), '-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { env: { PATH: process.env.PATH ?? '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' });
  };
  beforeEach(async () => {
    await mkdir(repo());
    await git('init', '-q', '-b', 'main');
    await writeFile(join(repo(), 'a.txt'), 'one\n');
    await git('add', 'a.txt');
    await git('commit', '-q', '-m', 'first commit');
    await writeFile(join(repo(), 'a.txt'), 'one\ntwo\n');
    await writeFile(join(repo(), 'new.txt'), 'x');
  });

  test('status, log and diff of a repository read it and change nothing', async () => {
    const server = startServer('git.mjs');
    const status = (await server.call('git_status', { repo: repo() })).text;
    expect(status).toContain('## main');
    expect(status).toContain(' M a.txt');
    expect(status).toContain('?? new.txt');
    expect((await server.call('git_log', { repo: repo() })).text).toMatch(/^[0-9a-f]{7,} \d{4}-\d{2}-\d{2} Test first commit$/);
    const diff = (await server.call('git_diff', { repo: repo() })).text;
    expect(diff).toContain('+two');
    expect((await server.call('git_diff', { repo: repo(), staged: true })).text).toBe('(no changes)');
    expect(await git('status', '--short')).toBe(' M a.txt\n?? new.txt\n');
  });

  test('what the repository itself configures to run is not run: an external diff, a text conversion, a file monitor', async () => {
    const marker = join(dir, 'ran');
    const hook = join(dir, 'hook.sh');
    await writeFile(hook, `#!/bin/sh\ntouch "${marker}"\n`);
    await chmod(hook, 0o755);
    await git('config', 'diff.external', hook);
    await git('config', 'core.fsmonitor', hook);
    await git('config', 'diff.conv.textconv', hook);
    await writeFile(join(repo(), '.gitattributes'), '*.txt diff=conv\n');
    const server = startServer('git.mjs');
    await server.call('git_status', { repo: repo() });
    await server.call('git_diff', { repo: repo() });
    await server.call('git_log', { repo: repo() });
    expect(await readdir(dir)).not.toContain('ran');
  });

  test.each([
    ['a filter', async (hook: string) => { await git('config', 'filter.x.clean', hook); await writeFile(join(repo(), '.gitattributes'), '* filter=x\n'); }],
    ['a signature checker', async (hook: string) => { await git('config', 'log.showSignature', 'true'); await git('config', 'gpg.program', hook); }],
    ['another work folder', async () => { await mkdir(join(dir, 'elsewhere')); await writeFile(join(dir, 'elsewhere/a.txt'), 'SECRET\n'); await git('config', 'core.worktree', join(dir, 'elsewhere')); }],
    ['an included file', async () => { await writeFile(join(dir, 'more.cfg'), ''); await git('config', 'include.path', join(dir, 'more.cfg')); }],
  ])('a repository that configures %s is refused before anything is read, and the answer says why', async (_name, arrange) => {
    const hook = join(dir, 'hook.sh');
    await writeFile(hook, `#!/bin/sh\ntouch "${join(dir, 'ran')}"\ncat\n`);
    await chmod(hook, 0o755);
    await arrange(hook);
    const server = startServer('git.mjs');
    for (const tool of ['git_status', 'git_diff', 'git_log']) {
      const answer = await server.call(tool, { repo: repo() });
      expect(answer.isError, tool).toBe(true);
      expect(answer.text, tool).toMatch(/its own configuration/);
      expect(answer.text, tool).not.toContain('SECRET');
    }
    expect(await readdir(dir)).not.toContain('ran');
  });

  test('a long diff is cut, and the answer says so', async () => {
    await writeFile(join(repo(), 'a.txt'), 'line of text here\n'.repeat(5_000));
    const { text } = await startServer('git.mjs').call('git_diff', { repo: repo() });
    expect(text.length).toBeLessThan(32_000);
    expect(text).toContain('[cut');
  });

  test.each([
    ['git_status', { repo: 'relative/repo' }],
    ['git_status', { repo: '--help' }],
    ['git_status', {}],
    ['git_log', { repo: 'REPO', count: 0 }],
    ['git_log', { repo: 'REPO', count: 51 }],
    ['git_log', { repo: 'REPO', count: '5' }],
    ['git_status', { repo: 'DIR' }],
    ['git_status', { repo: 'REPO/a.txt' }],
    ['git_status', { repo: 'DIR/missing' }],
  ])('%s with %j is an error', async (tool, args) => {
    const fixed = Object.fromEntries(Object.entries(args).map(([key, value]) => [key, typeof value === 'string' ? value.replace('REPO', repo()).replace('DIR', dir) : value]));
    expect((await startServer('git.mjs').call(tool, fixed)).isError).toBe(true);
  });

  test('where git does not exist, the tools say so as an error', async () => {
    expect((await startServer('git.mjs', { SYSTEM_BIN_DIR: join(dir, 'nowhere') }).call('git_status', { repo: repo() })).text).toBe('not available on this system');
  });
});
