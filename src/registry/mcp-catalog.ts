// Catalog of MCP servers a bot may be given.
//
// An MCP server is a command that runs on this machine, so the catalog lives in
// a file in the repository and nowhere else. The window and the API only ever
// refer to a server by name; they can never define a command.

import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
/** How to start one MCP server. Only the core's connector pool ever runs this. */
export type McpServerSpec = {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
};

export type McpServerEntry = McpServerSpec & { description: { pt: string; en: string } };

export const MCP_SERVER_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Values starting like this are paths inside the repository. */
const REPO_PATH_PREFIXES = ['./', 'mcp-servers/', 'config/'];

const fileSchema = z.record(
  z.string().regex(MCP_SERVER_NAME_RE),
  z.strictObject({
    description: z.strictObject({ pt: z.string().min(1), en: z.string().min(1) }),
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({}),
  }),
);

/** The Node the core itself runs on. `electron`: that binary is an Electron app told to behave as Node. */
export type Runtime = { execPath: string; electron: boolean };

/**
 * `node` in the catalog means "the Node the core runs on", wherever that is.
 * Inside the packaged app there is no `node`: the binary is the app itself,
 * and it only behaves as Node with ELECTRON_RUN_AS_NODE. Any other command is
 * left alone and gets no variable: one that is itself an Electron app would
 * open as Node.
 */
export function resolveRuntime(command: string, runtime: Runtime): { command: string; env: Record<string, string> } {
  if (command !== 'node') return { command, env: {} };
  return { command: runtime.execPath, env: runtime.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {} };
}

export async function loadMcpCatalog(
  file: string,
  repoRoot: string,
  runtime: Runtime = { execPath: process.execPath, electron: false },
): Promise<Record<string, McpServerEntry>> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }

  let parsed: z.infer<typeof fileSchema>;
  try {
    parsed = fileSchema.parse(JSON.parse(raw));
  } catch (error) {
    throw new Error(`${basename(file)} is not a valid MCP server catalog: ${(error as Error).message}`);
  }

  const resolve = (value: string) =>
    REPO_PATH_PREFIXES.some((prefix) => value.startsWith(prefix)) ? join(repoRoot, value) : value;

  const catalog: Record<string, McpServerEntry> = {};
  for (const [name, entry] of Object.entries(parsed)) {
    catalog[name] = {
      name,
      description: entry.description,
      command: resolveRuntime(entry.command, runtime).command,
      args: entry.args.map(resolve),
      // The runtime's own variable goes last: the file cannot switch it off.
      env: { ...Object.fromEntries(Object.entries(entry.env).map(([key, value]) => [key, resolve(value)])), ...resolveRuntime(entry.command, runtime).env },
    };
  }
  return catalog;
}
