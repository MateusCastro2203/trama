// What the native box shows before a command is added. The page cannot draw over it or change it.
import { describe, expect, test } from 'vitest';
import { mcpConfirmBox, normalizeMcpInput, visible } from '../../desktop/mcp-confirm.mjs';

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
