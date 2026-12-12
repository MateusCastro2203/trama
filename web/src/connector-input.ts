// What a person pastes, turned into command, arguments and variables.
//
// This is a convenience of the page, before the native box: the box still shows
// the result, and the result is what runs. So this never imitates a shell. A
// line is split the way a person reads it (spaces, quotes, backslash) and
// anything a shell would rewrite (a pipe, `$HOME`, `~`, a wildcard) is refused:
// the core starts the program directly, with no shell to expand it.

export type ParsedCommand = { command: string; args: string[]; env: Record<string, string> };
export type ParsedServer = ParsedCommand & { name: string };
export type LineError = 'empty' | 'quote' | 'shell' | 'lines' | 'env';
export type JsonError = 'json' | 'none' | 'remote' | 'shape';
type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

const SHELL_ANYWHERE = new Set(['|', ';', '&', '<', '>', '(', ')', '$', '`', '*', '?']);
const ENV_ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=/;
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function parseCommandLine(text: string): Result<ParsedCommand, LineError> {
  // A README breaks a long line with a backslash at the end.
  const line = text.replace(/\\\r?\n/g, ' ').trim();
  if (line === '') return { ok: false, error: 'empty' };
  if (/[\r\n]/.test(line)) return { ok: false, error: 'lines' };

  const tokens: string[] = [];
  let current = '';
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]!;
    if (quote === "'") {
      if (char === "'") quote = null;
      else current += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === '\\' && (line[i + 1] === '"' || line[i + 1] === '\\')) current += line[(i += 1)]!;
      else if (char === '$' || char === '`') return { ok: false, error: 'shell' };
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (char === '\\') {
      if (i + 1 >= line.length) return { ok: false, error: 'shell' };
      current += line[(i += 1)]!;
      started = true;
      continue;
    }
    if (char === ' ' || char === '\t') {
      if (started) tokens.push(current);
      current = '';
      started = false;
      continue;
    }
    if (SHELL_ANYWHERE.has(char)) return { ok: false, error: 'shell' };
    // A shell expands ~ only at the start of a word.
    if (char === '~' && !started) return { ok: false, error: 'shell' };
    current += char;
    started = true;
  }
  if (quote !== null) return { ok: false, error: 'quote' };
  if (started) tokens.push(current);

  const env: Record<string, string> = {};
  let first = 0;
  for (; first < tokens.length; first += 1) {
    const match = ENV_ASSIGNMENT.exec(tokens[first]!);
    if (!match) break;
    if (Object.hasOwn(env, match[1]!)) return { ok: false, error: 'env' };
    env[match[1]!] = tokens[first]!.slice(match[0].length);
  }
  const command = tokens[first];
  if (command === undefined || command === '') return { ok: false, error: 'empty' };
  return { ok: true, value: { command, args: tokens.slice(first + 1), env } };
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

/** A name to start from: the package or the file the command points at, else the program. */
export function suggestName(command: string, args: string[]): string {
  const runners = new Set(['npx', 'uvx', 'bunx', 'pnpx', 'node', 'python', 'python3', 'deno', 'bun']);
  const program = command.split('/').pop() ?? command;
  let source = program;
  if (runners.has(program)) {
    const target = args.find((arg) => arg !== '' && !arg.startsWith('-'));
    if (target !== undefined) {
      // "@scope/pkg@1.2" → "pkg"; "/path/My Server.mjs" → "My Server".
      const last = target.split('/').pop() ?? target;
      const at = last.indexOf('@', 1);
      source = (at > 0 ? last.slice(0, at) : last).replace(/\.[a-z]{1,4}$/i, '');
    }
  }
  const name = slug(source);
  return NAME_RE.test(name) ? name : 'conector';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The block a README shows: `{"mcpServers": {...}}`, its inner object, one server, or a fragment of either. */
export function parseMcpJson(text: string): Result<ParsedServer[], JsonError> {
  const trimmed = text.trim().replace(/,\s*$/, '');
  let parsed: unknown;
  let read = false;
  for (const candidate of [trimmed, `{${trimmed}}`]) {
    try {
      parsed = JSON.parse(candidate);
      read = true;
      break;
    } catch {
      // Try the next reading.
    }
  }
  if (!read) return { ok: false, error: 'json' };
  if (!isRecord(parsed)) return { ok: false, error: 'none' };

  const looksLikeServer = (value: Record<string, unknown>) => 'command' in value || 'url' in value;
  let table: Record<string, unknown>;
  if (isRecord(parsed.mcpServers)) table = parsed.mcpServers;
  else if (looksLikeServer(parsed)) table = { '': parsed };
  else table = parsed;

  const servers: ParsedServer[] = [];
  for (const [key, value] of Object.entries(table)) {
    if (!isRecord(value)) continue;
    if (!('command' in value)) {
      if ('url' in value) return { ok: false, error: 'remote' };
      continue;
    }
    const { command, args = [], env = {} } = value;
    if (typeof command !== 'string') return { ok: false, error: 'shape' };
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) return { ok: false, error: 'shape' };
    if (!isRecord(env) || !Object.values(env).every((item) => typeof item === 'string')) return { ok: false, error: 'shape' };
    const named = slug(key);
    servers.push({ name: NAME_RE.test(named) ? named : suggestName(command, args as string[]), command, args: [...(args as string[])], env: { ...(env as Record<string, string>) } });
  }
  if (servers.length === 0) return { ok: false, error: 'none' };
  return { ok: true, value: servers };
}
