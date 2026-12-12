// MCP servers the person added, next to the ones that come with the app.
//
// An MCP server is a command that runs on this machine. The built-in ones come
// from a file inside the app. The ones kept here were typed by the person and
// confirmed in a box the page cannot reach: this module only stores them. Who
// may call `add` is decided by the API (a secret only the shell has).

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { MCP_SERVER_NAME_RE, resolveRuntime, type McpServerEntry, type Runtime } from './mcp-catalog.ts';

export const MAX_USER_MCP_SERVERS = 30;
/** Command, arguments and variables together: all of it has to fit in the confirmation box. */
export const MAX_MCP_SPEC_CHARS = 1_000;
const MAX_DESCRIPTION_CHARS = 200;
/** Few of each: every argument and variable is one line of the confirmation box, and the box does not scroll. */
export const MAX_MCP_ARGS = 20;
export const MAX_MCP_ENV = 10;
const MAX_ARGS = MAX_MCP_ARGS;
const MAX_ENV = MAX_MCP_ENV;
/** Set by the core itself for a `node` server inside the app: a value typed here would be shown and then not used. */
const RESERVED_ENV = new Set(['ELECTRON_RUN_AS_NODE']);
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

/** What the person types. Nothing in it is trimmed or changed before it is stored. */
export type McpServerInput = { name: string; description?: string; command: string; args?: string[]; env?: Record<string, string> };

/** What the window may know. The values of the variables are not in it: they can hold a secret. */
export type McpServerInfo =
  | { name: string; description: { pt: string; en: string }; builtIn: true }
  | { name: string; description: { pt: string; en: string }; builtIn: false; command: string; args: string[]; envNames: string[] };

export class InvalidMcpServerError extends Error {
  readonly field: 'name' | 'description' | 'command' | 'args' | 'env';
  constructor(field: InvalidMcpServerError['field'], message: string) {
    super(message);
    this.name = 'InvalidMcpServerError';
    this.field = field;
  }
}
export class UnknownMcpServerError extends Error {
  constructor(name: string) {
    super(`unknown MCP server: ${name}`);
    this.name = 'UnknownMcpServerError';
  }
}
export class McpServerLimitError extends Error {
  constructor() {
    super(`there can be at most ${MAX_USER_MCP_SERVERS} added MCP servers`);
    this.name = 'McpServerLimitError';
  }
}

type Stored = { description: { pt: string; en: string }; command: string; args: string[]; env: Record<string, string> };

const fileSchema = z.strictObject({
  version: z.literal(1),
  servers: z.record(
    z.string().regex(MCP_SERVER_NAME_RE),
    z.strictObject({
      description: z.strictObject({ pt: z.string(), en: z.string() }),
      command: z.string().min(1),
      args: z.array(z.string()),
      env: z.record(z.string(), z.string()),
    }),
  ),
});

const INPUT_KEYS = new Set(['name', 'description', 'command', 'args', 'env']);

export class UserMcpServers {
  /**
   * Built-in and added servers, ready to run. One object for the whole life of
   * the core, changed in place: whoever holds it sees a new server at once.
   */
  readonly entries: Record<string, McpServerEntry>;
  private readonly builtIn: ReadonlySet<string>;
  private readonly added = new Map<string, Stored>();
  private readonly file: string;
  private readonly runtime: Runtime;
  /** Changes run one at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(options: { file: string; builtIn: Record<string, McpServerEntry>; runtime: Runtime }) {
    this.file = options.file;
    this.runtime = options.runtime;
    this.builtIn = new Set(Object.keys(options.builtIn));
    this.entries = { ...options.builtIn };
  }

  static async open(options: { file: string; builtIn: Record<string, McpServerEntry>; runtime: Runtime }): Promise<UserMcpServers> {
    const servers = new UserMcpServers(options);
    let raw: string | null = null;
    try {
      raw = await readFile(options.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (raw === null) return servers;
    try {
      const parsed = fileSchema.parse(JSON.parse(raw));
      for (const [name, stored] of Object.entries(parsed.servers)) {
        if (servers.builtIn.has(name)) {
          // A hand-edited file must not swap the command of a server that comes with the app.
          console.error(`trama: ${options.file}: "${name}" is the name of a built-in MCP server and was ignored`);
          continue;
        }
        servers.put(name, stored);
      }
    } catch (error) {
      // Never overwrite in silence something a person may have edited by hand.
      const aside = `${options.file}.broken`;
      await rename(options.file, aside);
      console.error(`trama: ${options.file} could not be read and was moved to ${aside}:`, (error as Error).message);
    }
    return servers;
  }

  /** Names of every server, built-in first. */
  names(): string[] {
    return Object.keys(this.entries);
  }

  has(name: string): boolean {
    return Object.hasOwn(this.entries, name);
  }

  list(): McpServerInfo[] {
    return Object.values(this.entries).map((entry) => {
      const stored = this.added.get(entry.name);
      if (!stored) return { name: entry.name, description: entry.description, builtIn: true as const };
      return { name: entry.name, description: stored.description, builtIn: false as const, command: stored.command, args: [...stored.args], envNames: Object.keys(stored.env) };
    });
  }

  /** Throws what `add` would throw, and changes nothing. */
  check(input: McpServerInput): void {
    this.validate(input);
  }

  add(input: McpServerInput): Promise<McpServerInfo> {
    return this.change(async () => {
      const { name, stored } = this.validate(input);
      const next = new Map(this.added).set(name, stored);
      await this.save(next);
      this.put(name, stored);
      return this.list().find((server) => server.name === name)!;
    });
  }

  remove(name: string): Promise<void> {
    return this.change(async () => {
      if (this.builtIn.has(name)) throw new InvalidMcpServerError('name', 'a built-in MCP server cannot be removed');
      if (!this.added.has(name)) throw new UnknownMcpServerError(name);
      const next = new Map(this.added);
      next.delete(name);
      await this.save(next);
      this.added.delete(name);
      delete this.entries[name];
    });
  }

  private put(name: string, stored: Stored): void {
    this.added.set(name, stored);
    const how = resolveRuntime(stored.command, this.runtime);
    // The runtime's own variable goes last: the person's entry cannot switch it off.
    this.entries[name] = { name, description: stored.description, command: how.command, args: [...stored.args], env: { ...stored.env, ...how.env } };
  }

  private validate(input: McpServerInput): { name: string; stored: Stored } {
    const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
    for (const key of Object.keys(raw)) if (!INPUT_KEYS.has(key)) throw new InvalidMcpServerError('name', `unexpected field: ${key}`);

    const name = raw.name;
    if (typeof name !== 'string' || !MCP_SERVER_NAME_RE.test(name)) {
      throw new InvalidMcpServerError('name', 'the name uses lowercase letters, digits and hyphens, 1 to 40 characters');
    }
    if (this.has(name)) throw new InvalidMcpServerError('name', 'another MCP server already has this name');

    const description = raw.description ?? '';
    if (typeof description !== 'string' || description.length > MAX_DESCRIPTION_CHARS || /[\r\n\0]/.test(description)) {
      throw new InvalidMcpServerError('description', `the description is one line of at most ${MAX_DESCRIPTION_CHARS} characters`);
    }

    // Shown and run exactly as typed, so what would not be seen in the box is refused: edges of space, line breaks.
    const command = raw.command;
    if (typeof command !== 'string' || command === '' || command !== command.trim() || /[\r\n\0]/.test(command)) {
      throw new InvalidMcpServerError('command', 'the command is one line with no space at either end');
    }
    // A relative path would be resolved against a folder the box does not show.
    if (command.includes('/') && !command.startsWith('/')) {
      throw new InvalidMcpServerError('command', 'the command is a program name or an absolute path');
    }

    const args = raw.args ?? [];
    if (!Array.isArray(args) || args.length > MAX_ARGS || args.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) {
      throw new InvalidMcpServerError('args', `the arguments are at most ${MAX_ARGS} texts`);
    }

    const env = raw.env ?? {};
    if (
      typeof env !== 'object' ||
      env === null ||
      Array.isArray(env) ||
      Object.keys(env).length > MAX_ENV ||
      Object.entries(env).some(([key, value]) => !ENV_NAME_RE.test(key) || RESERVED_ENV.has(key) || typeof value !== 'string' || value.includes('\0'))
    ) {
      throw new InvalidMcpServerError('env', `the variables are at most ${MAX_ENV} names with a text each`);
    }

    const size = command.length + (args as string[]).reduce((sum, arg) => sum + arg.length, 0) + Object.entries(env as Record<string, string>).reduce((sum, [key, value]) => sum + key.length + value.length, 0);
    if (size > MAX_MCP_SPEC_CHARS) throw new InvalidMcpServerError('command', `command, arguments and variables together can have at most ${MAX_MCP_SPEC_CHARS} characters`);

    if (this.added.size >= MAX_USER_MCP_SERVERS) throw new McpServerLimitError();

    const shown = description.trim() === '' ? name : description;
    return { name, stored: { description: { pt: shown, en: shown }, command, args: [...(args as string[])], env: { ...(env as Record<string, string>) } } };
  }

  /** Written whole to a temporary file first; readable by the owner only, since a variable may hold a secret. */
  private async save(added: Map<string, Stored>): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ version: 1, servers: Object.fromEntries(added) }, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.file);
  }

  private change<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => {});
    return run;
  }
}
