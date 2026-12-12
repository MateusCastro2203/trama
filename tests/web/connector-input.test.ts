// Turning what a person pastes into command, arguments and variables.
// This runs in the page, before the native box: the box still shows exactly what will run.
import { describe, expect, test } from 'vitest';
import { parseCommandLine, parseMcpJson, suggestName } from '../../web/src/connector-input.ts';

const ok = (text: string) => {
  const result = parseCommandLine(text);
  if (!result.ok) throw new Error(`expected ok, got ${result.error}`);
  return result.value;
};
const bad = (text: string) => {
  const result = parseCommandLine(text);
  return result.ok ? 'ok' : result.error;
};

describe('parseCommandLine', () => {
  test('splits a plain line at spaces', () => {
    expect(ok('npx -y @modelcontextprotocol/server-filesystem /Users/me/Docs')).toEqual({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/Users/me/Docs'], env: {} });
    expect(ok('  uvx   mcp-server-time  ')).toEqual({ command: 'uvx', args: ['mcp-server-time'], env: {} });
  });

  test('quotes keep a path with spaces whole, and are not part of it', () => {
    expect(ok('npx server "/Users/me/My Docs"').args).toEqual(['server', '/Users/me/My Docs']);
    expect(ok("npx server '/Users/me/My Docs'").args).toEqual(['server', '/Users/me/My Docs']);
    expect(ok('tool --name="two words" x').args).toEqual(['--name=two words', 'x']);
    expect(ok('tool ""').args).toEqual(['']);
  });

  test('a backslash keeps the next character as it is', () => {
    expect(ok('tool /Users/me/My\\ Docs').args).toEqual(['/Users/me/My Docs']);
    expect(ok('tool "say \\"hi\\""').args).toEqual(['say "hi"']);
    expect(ok("tool 'a\\b'").args).toEqual(['a\\b']);
  });

  test('a line broken with a backslash at the end, as in a README, is one line', () => {
    expect(ok('npx -y \\\n  server \\\n  /tmp/x')).toEqual({ command: 'npx', args: ['-y', 'server', '/tmp/x'], env: {} });
  });

  test('NAME=value before the program is a variable; after it, an argument', () => {
    expect(ok('API_KEY=abc MODE="read only" uvx server --opt=1')).toEqual({ command: 'uvx', args: ['server', '--opt=1'], env: { API_KEY: 'abc', MODE: 'read only' } });
    expect(ok('X=1 tool A=2').args).toEqual(['A=2']);
  });

  test.each([
    ['a pipe', 'cat x | sh', 'shell'],
    ['a second command', 'tool; rm -rf /', 'shell'],
    ['and-and', 'tool && other', 'shell'],
    ['a redirect', 'tool > /tmp/out', 'shell'],
    ['a variable to expand', 'tool $HOME/x', 'shell'],
    ['a variable inside double quotes', 'tool "$HOME/x"', 'shell'],
    ['a command substitution', 'tool `id`', 'shell'],
    ['parentheses', 'tool $(id)', 'shell'],
    ['a home shortcut', 'tool ~/Docs', 'shell'],
    ['a wildcard', 'tool /tmp/*.md', 'shell'],
    ['a background mark', 'tool &', 'shell'],
    ['a quote that never closes', 'tool "abc', 'quote'],
    ['a single quote that never closes', "tool 'abc", 'quote'],
    ['nothing', '   ', 'empty'],
    ['only variables', 'A=1 B=2', 'empty'],
    ['two lines', 'tool a\ntool b', 'lines'],
    ['the same variable twice', 'A=1 A=2 tool', 'env'],
  ])('refuses %s instead of guessing what a shell would do', (_label, text, error) => {
    expect(bad(text)).toBe(error);
  });

  test('what a shell would treat specially is plain text inside single quotes', () => {
    expect(ok("tool '$HOME|x;~*'").args).toEqual(['$HOME|x;~*']);
    expect(ok('tool a~b x=~').args).toEqual(['a~b', 'x=~']);
  });
});

describe('parseMcpJson', () => {
  const entry = { command: 'npx', args: ['-y', 'server-x', '/Users/me/My Docs'], env: { KEY: 'v' } };
  const list = (text: string) => {
    const result = parseMcpJson(text);
    if (!result.ok) throw new Error(`expected ok, got ${result.error}`);
    return result.value;
  };
  const error = (text: string) => {
    const result = parseMcpJson(text);
    return result.ok ? 'ok' : result.error;
  };

  test('reads the block every README shows', () => {
    expect(list(JSON.stringify({ mcpServers: { Files: entry } }))).toEqual([{ name: 'files', command: 'npx', args: entry.args, env: { KEY: 'v' } }]);
  });

  test('reads the inner object, and one server on its own', () => {
    expect(list(JSON.stringify({ 'my_files': entry }))[0]!.name).toBe('my-files');
    expect(list(JSON.stringify(entry))).toEqual([{ name: 'server-x', command: 'npx', args: entry.args, env: { KEY: 'v' } }]);
  });

  test('a fragment pasted without the outer braces is read too', () => {
    expect(list('"files": { "command": "uvx", "args": ["s"] }')).toEqual([{ name: 'files', command: 'uvx', args: ['s'], env: {} }]);
    expect(list('"mcpServers": { "a": { "command": "x" } },')[0]).toEqual({ name: 'a', command: 'x', args: [], env: {} });
  });

  test('several servers come back in order, for the person to pick one', () => {
    expect(list(JSON.stringify({ mcpServers: { a: entry, b: { command: 'uvx' } } })).map((s) => s.name)).toEqual(['a', 'b']);
  });

  test.each([
    ['text that is not JSON', 'npx server', 'json'],
    ['a server by URL', JSON.stringify({ mcpServers: { remote: { url: 'https://x/mcp' } } }), 'remote'],
    ['a server by URL with a type', JSON.stringify({ r: { type: 'http', url: 'https://x' } }), 'remote'],
    ['no server at all', '{}', 'none'],
    ['args that are not texts', JSON.stringify({ a: { command: 'x', args: [1] } }), 'shape'],
    ['env that is not texts', JSON.stringify({ a: { command: 'x', env: { A: 1 } } }), 'shape'],
    ['a command that is not text', JSON.stringify({ a: { command: ['x'] } }), 'shape'],
    ['a list', '[1]', 'none'],
  ])('refuses %s', (_label, text, code) => {
    expect(error(text)).toBe(code);
  });

  test('nothing in the values is changed', () => {
    expect(list(JSON.stringify({ a: { command: 'x', args: ['  spaced  ', ''] } }))[0]!.args).toEqual(['  spaced  ', '']);
  });
});

describe('suggestName', () => {
  test.each([
    ['npx', ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'], 'server-filesystem'],
    ['uvx', ['mcp-server-time'], 'mcp-server-time'],
    ['node', ['/Users/me/tools/My Server.mjs'], 'my-server'],
    ['/usr/local/bin/files-mcp', ['--root', '/x'], 'files-mcp'],
    ['npx', ['-y', 'pkg@1.2.3'], 'pkg'],
    ['docker', ['run', '-i', 'img'], 'docker'],
    ['x'.repeat(60), [], 'x'.repeat(40)],
    ['???', [], 'conector'],
  ])('%s %j → %s', (command, args, name) => {
    expect(suggestName(command, args)).toBe(name);
    expect(suggestName(command, args)).toMatch(/^[a-z0-9][a-z0-9-]{0,39}$/);
  });
});
