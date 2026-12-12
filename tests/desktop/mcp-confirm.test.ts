// What the native box shows before a command is added. The page cannot draw over it or change it.
import { describe, expect, test, vi } from 'vitest';
import { createMcpAdder, mcpConfirmBox, normalizeMcpInput, visible } from '../../desktop/mcp-confirm.mjs';

const input = { name: 'files', description: 'My files', command: '/usr/local/bin/files-mcp', args: ['--root', '/Users/me/My Docs'], env: { MODE: 'read' } };

describe('normalizeMcpInput', () => {
  test('keeps the known fields exactly as given and fills the optional ones', () => {
    expect(normalizeMcpInput(input)).toEqual(input);
    expect(normalizeMcpInput({ name: 'a', command: ' x ' })).toEqual({ name: 'a', description: '', command: ' x ', args: [], env: {} });
  });

  test('drops anything else the page sent along', () => {
    expect(normalizeMcpInput({ ...input, cwd: '/tmp', shell: true })).toEqual(input);
  });

  test.each([
    ['not an object', 'x'],
    ['null', null],
    ['an array', []],
    ['a name that is not text', { ...input, name: 5 }],
    ['a command that is not text', { ...input, command: ['a'] }],
    ['args that are not a list', { ...input, args: 'a b' }],
    ['an arg that is not text', { ...input, args: ['a', 1] }],
    ['env that is a list', { ...input, env: ['A=1'] }],
    ['an env value that is not text', { ...input, env: { A: 1 } }],
    ['a description that is not text', { ...input, description: {} }],
  ])('refuses %s', (_label, raw) => {
    expect(normalizeMcpInput(raw)).toBeNull();
  });

  test('an object with a getter is read once into plain values', () => {
    let reads = 0;
    const tricky = { name: 'a', get command() { reads += 1; return reads === 1 ? '/bin/safe' : '/bin/evil'; } };
    const plain = normalizeMcpInput(tricky)!;
    expect(plain.command).toBe('/bin/safe');
    expect(plain.command).toBe('/bin/safe');
  });
});

describe('visible', () => {
  test('ordinary text is shown between marks, so a space at an edge can be seen', () => {
    expect(visible('--root')).toBe('«--root»');
    expect(visible(' x ')).toBe('« x »');
    expect(visible('')).toBe('«»');
    expect(visible('São Paulo/ação')).toBe('«São Paulo/ação»');
  });

  test.each([
    ['a line break', 'a\nb', '«a\\u{a}b»'],
    ['a tab', 'a\tb', '«a\\u{9}b»'],
    ['a zero-width space', 'a\u200bb', '«a\\u{200b}b»'],
    ['a right-to-left override', 'a\u202eb', '«a\\u{202e}b»'],
    ['a no-break space', 'a\u00a0b', '«a\\u{a0}b»'],
    ['a variation selector', 'a\u{fe0f}b', '«a\\u{fe0f}b»'],
    ['a tag character', 'a\u{e0041}b', '«a\\u{e0041}b»'],
    ['a combining grapheme joiner', 'a\u{34f}b', '«a\\u{34f}b»'],
    ['a blank braille pattern', 'a\u{2800}b', '«a\\u{2800}b»'],
    ['a combining accent', 'a\u{301}b', '«a\\u{301}b»'],
    ['a halfwidth filler', 'a\u{ffa0}b', '«a\\u{ffa0}b»'],
    ['a byte order mark', '\ufeffa', '«\\u{feff}a»'],
  ])('%s is shown as its code', (_label, text, shown) => {
    expect(visible(text)).toBe(shown);
  });
});

describe('mcpConfirmBox', () => {
  test('shows the name, the command, every argument and every variable with its value', () => {
    const box = mcpConfirmBox(input, 'en');
    expect(box.message).toContain('files');
    expect(box.detail).toContain('«/usr/local/bin/files-mcp»');
    expect(box.detail).toContain('1. «--root»');
    expect(box.detail).toContain('2. «/Users/me/My Docs»');
    expect(box.detail).toContain('MODE=«read»');
    expect(box.detail).toMatch(/runs on this computer/i);
  });

  test('cancel is the first button and the default: Enter never adds', () => {
    const box = mcpConfirmBox(input, 'en');
    expect(box.buttons).toEqual(['Cancel', 'Add']);
    expect(box.defaultId).toBe(0);
    expect(box.cancelId).toBe(0);
    expect(box.confirmId).toBe(1);
  });

  test('in Portuguese', () => {
    const box = mcpConfirmBox(input, 'pt');
    expect(box.buttons).toEqual(['Cancelar', 'Adicionar']);
    expect(box.detail).toMatch(/roda neste computador/i);
    expect(box.detail).toContain('Argumentos (2)');
  });

  test('no arguments and no variables are said, not left out', () => {
    const box = mcpConfirmBox({ name: 'bare', description: '', command: '/bin/tool', args: [], env: {} }, 'en');
    expect(box.detail).toContain('Arguments: none');
    expect(box.detail).toContain('Variables: none');
  });

  test('an argument that tries to look like another line of the box cannot', () => {
    const box = mcpConfirmBox({ ...input, args: ['ok\n2. «--safe»'] }, 'en');
    expect(box.detail).toContain('1. «ok\\u{a}2. «--safe»»');
    expect(box.detail.split('\n').filter((line) => /^2\. /.test(line))).toEqual([]);
  });

  test('node as the command is explained: it is the Node inside the app', () => {
    expect(mcpConfirmBox({ ...input, command: 'node' }, 'en').detail).toMatch(/Node that comes with Trama/);
    expect(mcpConfirmBox(input, 'en').detail).not.toMatch(/Node that comes with Trama/);
  });

  test('an unknown language falls back to English', () => {
    expect(mcpConfirmBox(input, 'xx' as never).buttons).toEqual(['Cancel', 'Add']);
  });
});

describe('mcpConfirmBox: the description', () => {
  test('the description that will be listed is in the box too', () => {
    expect(mcpConfirmBox(input, 'en').detail).toContain('Description:\n«My files»');
    expect(mcpConfirmBox({ ...input, description: '' }, 'en').detail).not.toContain('Description');
  });
});

describe('createMcpAdder: what the shell does with a request from the page', () => {
  const config = { apiBase: 'http://127.0.0.1:1', token: 'window-token' };
  function make(options: { check?: { status: number; body: unknown }; add?: { status: number; body: unknown }; answer?: number | Promise<number> } = {}) {
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fetchImpl = vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
      calls.push({ url, headers: init.headers, body: init.body });
      const reply = url.endsWith('/check') ? (options.check ?? { status: 200, body: { ok: true } }) : (options.add ?? { status: 201, body: { server: { name: 'files' } } });
      return { ok: reply.status < 300, status: reply.status, json: async () => reply.body };
    });
    const boxes: { message: string; detail: string }[] = [];
    const ask = vi.fn(async (box: { message: string; detail: string }) => {
      boxes.push(box);
      return options.answer ?? 1;
    });
    const add = createMcpAdder({ fetch: fetchImpl as never, ask: ask as never, config: () => config, shellToken: () => 'shell-secret' });
    return { add, calls, boxes, ask };
  }

  test('with a yes, what was shown is what is sent, and only that request carries the shell secret', async () => {
    const { add, calls, boxes } = make();
    expect(await add({ ...input, cwd: '/tmp' }, 'en')).toEqual({ ok: true, server: { name: 'files' } });
    expect(calls.map((call) => call.url)).toEqual(['http://127.0.0.1:1/mcp-servers/check', 'http://127.0.0.1:1/mcp-servers']);
    expect(calls[0]!.headers['X-Trama-Shell']).toBeUndefined();
    expect(calls[1]!.headers['X-Trama-Shell']).toBe('shell-secret');
    expect(calls[1]!.body).toBe(calls[0]!.body);
    expect(JSON.parse(calls[1]!.body)).toEqual(input);
    expect(boxes[0]).toMatchObject(mcpConfirmBox(JSON.parse(calls[1]!.body), 'en'));
  });

  test('with a no, nothing is sent to be added', async () => {
    const { add, calls } = make({ answer: 0 });
    expect(await add(input, 'en')).toEqual({ ok: false, error: 'cancelled' });
    expect(calls.map((call) => call.url)).toEqual(['http://127.0.0.1:1/mcp-servers/check']);
  });

  test('any answer that is not the Add button is a no', async () => {
    for (const answer of [2, -1, '1' as never, true as never]) {
      const { add, calls } = make({ answer });
      expect((await add(input, 'en')).ok).toBe(false);
      expect(calls.length).toBe(1);
    }
  });

  test('what the core would refuse never reaches a box', async () => {
    const { add, ask, calls } = make({ check: { status: 400, body: { error: 'invalid_mcp_server', field: 'name' } } });
    expect(await add(input, 'en')).toEqual({ ok: false, error: 'invalid_mcp_server', field: 'name' });
    expect(ask).not.toHaveBeenCalled();
    expect(calls.length).toBe(1);
  });

  test('a request of the wrong shape asks nobody and calls nothing', async () => {
    const { add, ask, calls } = make();
    expect(await add({ name: 'x', command: 5 }, 'en')).toEqual({ ok: false, error: 'invalid_mcp_server' });
    expect(ask).not.toHaveBeenCalled();
    expect(calls.length).toBe(0);
  });

  test('one box at a time: a second request while one is open is refused, and the next one after it works', async () => {
    let release: (value: number) => void = () => {};
    const { add, ask } = make({ answer: new Promise<number>((resolve) => (release = resolve)) });
    const first = add(input, 'en');
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(await add({ ...input, name: 'other' }, 'en')).toEqual({ ok: false, error: 'busy' });
    release(1);
    expect((await first).ok).toBe(true);
    expect((await add(input, 'en')).ok).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  test('after a no, the page has to wait before it can ask again', async () => {
    let now = 1_000;
    const calls: string[] = [];
    const add = createMcpAdder({
      fetch: (async (url: string) => (calls.push(url), { ok: true, status: 200, json: async () => ({}) })) as never,
      ask: async () => 0,
      config: () => config,
      shellToken: () => 'shell-secret',
      now: () => now,
    });
    expect(await add(input, 'en')).toEqual({ ok: false, error: 'cancelled' });
    expect(await add(input, 'en')).toEqual({ ok: false, error: 'busy' });
    now += 3_000;
    expect(await add(input, 'en')).toEqual({ ok: false, error: 'cancelled' });
  });

  test('a core that cannot be reached is a failure, not a crash; the secret is not in the answer', async () => {
    const add = createMcpAdder({ fetch: (async () => Promise.reject(new Error('down shell-secret'))) as never, ask: async () => 1, config: () => config, shellToken: () => 'shell-secret', log: () => {} });
    const result = await add(input, 'en');
    expect(result).toEqual({ ok: false, error: 'failed' });
  });

  test('without a core address or a secret nothing is asked', async () => {
    const ask = vi.fn(async () => 1);
    expect(await createMcpAdder({ fetch: vi.fn() as never, ask, config: () => null, shellToken: () => 'x' })(input, 'en')).toEqual({ ok: false, error: 'failed' });
    expect(await createMcpAdder({ fetch: vi.fn() as never, ask, config: () => config, shellToken: () => null })(input, 'en')).toEqual({ ok: false, error: 'failed' });
    expect(ask).not.toHaveBeenCalled();
  });
});
