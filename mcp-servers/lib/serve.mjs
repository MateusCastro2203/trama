// What every server of the app shares: the JSON-RPC loop over stdio and the
// checks on what a model sends. `notes.mjs` keeps its own copy of the loop on
// purpose: it is the one to read to see the protocol with nothing hidden.

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/** A failure the model should read: it becomes an error result, not a protocol error. */
export class ToolError extends Error {}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

/** A required (or optional) text argument within a length. */
export function textArg(args, key, { max, min = 1, optional = false } = {}) {
  const value = args?.[key];
  if (value === undefined && optional) return undefined;
  if (typeof value !== 'string') throw new ToolError(`${key} must be text`);
  if (value.length < min || value.length > max || value.includes('\0')) throw new ToolError(`${key} must have ${min} to ${max} characters`);
  return value;
}

/** A whole-number argument within a range. */
export function intArg(args, key, { min, max, fallback } = {}) {
  const value = args?.[key];
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new ToolError(`${key} must be a whole number from ${min} to ${max}`);
  return value;
}

/** A calendar day `YYYY-MM-DD` as the UTC millisecond of its start; a day that does not exist is refused. */
export function dayArg(args, key) {
  const value = args?.[key];
  const match = typeof value === 'string' ? DATE_RE.exec(value) : null;
  const ms = match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : NaN;
  if (Number.isNaN(ms) || formatDay(ms) !== value) throw new ToolError(`${key} must be a real date written YYYY-MM-DD`);
  return ms;
}

export const formatDay = (ms) => new Date(ms).toISOString().slice(0, 10);
export { DAY_MS };

/** Runs calls one after another: a server that keeps a file must not interleave two changes. */
export function serial() {
  let last = Promise.resolve();
  return (work) => {
    const next = last.then(work, work);
    last = next.catch(() => {});
    return next;
  };
}

/**
 * Runs one system program with arguments and, if given, text on its input.
 * No shell is involved: an argument is never read as a command.
 */
export function runProgram(file, args, { input = '', timeoutMs = 5_000, maxOutput = 1_000_000, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'ignore'], env: { LANG: 'en_US.UTF-8', LC_CTYPE: 'en_US.UTF-8', ...env } });
    let output = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (output.length < maxOutput) output += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new ToolError(error.code === 'ENOENT' ? 'not available on this system' : 'the system program could not be started'));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(output);
      else reject(new ToolError('the system program failed'));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** Where the system's own programs are. A test points this at stand-ins. */
export const SYSTEM_BIN_DIR = process.env.SYSTEM_BIN_DIR || '/usr/bin';

/**
 * Starts answering. `tools`: [{ name, description, inputSchema, run(args, signal) → text }].
 * `signal` aborts when the client cancels that call.
 */
export function serve({ name, tools }) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const result = (text, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });

  async function callTool(toolName, args, signal) {
    const tool = typeof toolName === 'string' ? byName.get(toolName) : undefined;
    if (!tool) return result(`unknown tool: ${String(toolName)}`, true);
    try {
      return result(await tool.run(args !== null && typeof args === 'object' ? args : {}, signal));
    } catch (error) {
      // Only a ToolError's text was written for the model; anything else could name a path.
      return result(error instanceof ToolError ? error.message : 'the tool failed', true);
    }
  }

  /** Calls still running, by request id, so a cancel can reach them. */
  const running = new Map();

  async function handle(message) {
    switch (message.method) {
      case 'initialize':
        return { protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name, version: '1.0.0' } };
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })) };
      case 'tools/call': {
        const control = new AbortController();
        running.set(message.id, control);
        try {
          return await callTool(message.params?.name, message.params?.arguments, control.signal);
        } finally {
          running.delete(message.id);
        }
      }
      case 'notifications/cancelled':
        running.get(message.params?.requestId)?.abort();
        return {};
      default:
        throw Object.assign(new Error(`method not found: ${message.method}`), { code: -32601 });
    }
  }

  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const lines = createInterface({ input: process.stdin });
  lines.on('line', async (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message === null || typeof message !== 'object' || typeof message.method !== 'string') return;
    const isRequest = message.id !== undefined && message.id !== null;
    try {
      const answer = await handle(message);
      if (isRequest) send({ jsonrpc: '2.0', id: message.id, result: answer });
    } catch (error) {
      if (isRequest) send({ jsonrpc: '2.0', id: message.id, error: { code: error.code ?? -32603, message: error.code ? error.message : 'internal error' } });
    }
  });
  // The client closing our input is how it tells us to leave.
  lines.on('close', () => process.exit(0));
}

/** A required setting from the environment, or the server leaves with a message on stderr. */
export function requiredEnv(server, key) {
  const value = process.env[key];
  if (!value) {
    console.error(`${server}: ${key} is required`);
    process.exit(1);
  }
  return value;
}

const object = (properties, required = []) => ({ type: 'object', properties, required });
export { object as schema };
