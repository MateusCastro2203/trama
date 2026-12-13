// Starts one of the app's own MCP servers as a child and speaks JSON-RPC to it, the way the core does.
import { spawn, type ChildProcess } from 'node:child_process';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

type Reply = { id?: number; result?: any; error?: { code: number; message: string } };

const children = new Set<ChildProcess>();

export function killServers(): void {
  for (const child of children) child.kill('SIGKILL');
  children.clear();
}

export function startServer(file: string, env: Record<string, string> = {}) {
  const proc = spawn(process.execPath, [join(import.meta.dirname, '../../mcp-servers', file)], {
    env: { PATH: process.env.PATH ?? '', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  children.add(proc);
  const waiting = new Map<number, (reply: Reply) => void>();
  createInterface({ input: proc.stdout! }).on('line', (line) => {
    const reply = JSON.parse(line) as Reply;
    if (reply.id !== undefined) waiting.get(reply.id)?.(reply);
  });
  let stderr = '';
  proc.stderr!.on('data', (chunk) => (stderr += chunk));
  let nextId = 0;
  const request = (method: string, params: unknown = {}) =>
    new Promise<Reply>((resolve, reject) => {
      const id = (nextId += 1);
      const timer = setTimeout(() => reject(new Error(`no reply to ${method}: ${stderr}`)), 5_000);
      waiting.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      proc.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  /** A message with no id: the server answers nothing. */
  const notify = async (method: string, params: unknown = {}) => void proc.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  /** The text a tool answered and whether it was an error. */
  const call = async (name: string, args: unknown = {}) => {
    const result = (await request('tools/call', { name, arguments: args })).result;
    return { text: result.content[0].text as string, isError: result.isError === true };
  };
  const toolNames = async () => ((await request('tools/list')).result.tools as { name: string }[]).map((tool) => tool.name);
  const exited = new Promise<number | null>((resolve) => proc.on('exit', (code) => resolve(code)));
  return { request, notify, call, toolNames, exited, stderr: () => stderr };
}

/** A folder of stand-ins for system programs: each writes what it was given to `<dir>/<name>.args` (and its input to `<name>.in`). */
export async function fakeBins(dir: string, programs: Record<string, string>): Promise<string> {
  const bin = join(dir, 'bin');
  await mkdir(bin, { recursive: true });
  for (const [name, output] of Object.entries(programs)) {
    const script = `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${dir}/${name}.args"\ncat > "${dir}/${name}.in"\nprintf '%s' '${output}'\n`;
    await writeFile(join(bin, name), script);
    await chmod(join(bin, name), 0o755);
  }
  return bin;
}
