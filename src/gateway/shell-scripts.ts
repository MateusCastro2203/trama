// What a shell command would run, read before the person is asked.
//
// The approval card shows a command line. `python3 x.py` says nothing about
// what x.py does, and a bot with the files connector can write x.py with no
// approval. So before the gateway asks, it reads every file of the workspace
// the command names, and the card shows each one whole, with its hash. After
// the approval and before the command runs, the gateway looks again: a file
// changed, removed or added while the person was reading means the call does
// not run.
//
// What this does not do: read a shell. It only finds names. A file reached
// through a variable, a script that imports another, a `make` that reads its
// Makefile unnamed: none of those is seen. The command itself stays on the
// card, as before.

import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { APPROVAL_SCRIPT_MAX_CHARS, APPROVAL_SCRIPTS_MAX, type ApprovalScript } from '../core/events.ts';

export const SCRIPT_MAX_CHARS = APPROVAL_SCRIPT_MAX_CHARS;
const MAX_TOKENS = 400;
const MAX_TOKEN_CHARS = 1_000;

/** What to show on the card, or why the call cannot go on. */
export type Inspection = { scripts: ApprovalScript[] } | { refuse: string };
export type Inspector = (server: string, tool: string, args: unknown) => Promise<Inspection>;

const SEPARATORS = new Set([' ', '\t', '\n', '\r', ';', '&', '|', '(', ')', '<', '`', '$', '{', '}', '=', ',']);

/**
 * The words of a command line that could be file names. Not a shell parser:
 * it cuts at spaces and at the signs that join commands, and drops the word
 * after `>`, which is where a command writes, not what it runs.
 * `quotes`: keep what is inside quotes as one word.
 */
function wordsOf(command: string, quotes: boolean): string[] {
  const words: string[] = [];
  let word = '';
  let quote: string | null = null;
  let isOutput = false;
  const flush = () => {
    if (word === '') return;
    if (!isOutput) words.push(word);
    isOutput = false;
    word = '';
  };
  for (const char of command) {
    if (quote !== null) {
      if (char === quote) quote = null;
      else word += char;
    } else if (char === "'" || char === '"') {
      if (quotes) quote = char;
      else flush();
    } else if (char === '>') {
      flush();
      isOutput = true;
    } else if (SEPARATORS.has(char)) flush();
    else word += char;
  }
  flush();
  return words;
}

export function createShellInspector(options: { workspace: string; server?: string; tool?: string }): Inspector {
  const server = options.server ?? 'shell';
  const tool = options.tool ?? 'run_command';

  return async (calledServer, calledTool, args) => {
    if (calledServer !== server || calledTool !== tool || args === null || typeof args !== 'object') return { scripts: [] };
    const { command, cwd } = args as { command?: unknown; cwd?: unknown };
    if (typeof command !== 'string') return { scripts: [] };

    let root: string;
    try {
      root = await realpath(options.workspace);
    } catch {
      // No workspace yet: no bot wrote anything there.
      return { scripts: [] };
    }
    const inside = (path: string) => path.startsWith(root + sep);
    const real = async (path: string) => realpath(path).catch(() => null);
    const start = typeof cwd === 'string' && isAbsolute(cwd) ? ((await real(cwd)) ?? root) : root;

    const words = [...new Set([...wordsOf(command, true), ...wordsOf(command, false)])].filter((word) => word.length <= MAX_TOKEN_CHARS && !word.includes('\0')).slice(0, MAX_TOKENS);
    // A word may be meant from where the command starts, or from a folder the command names (`cd sub && node x.mjs`).
    const bases = [start];
    for (const word of words) {
      const folder = await real(isAbsolute(word) ? word : join(start, word));
      if (folder !== null && (folder === root || inside(folder)) && !bases.includes(folder) && (await stat(folder)).isDirectory()) bases.push(folder);
    }

    const found = new Set<string>();
    for (const word of words) {
      for (const base of isAbsolute(word) ? [''] : bases) {
        // The real path: a link out of the workspace is a file outside it, which a bot cannot write without an approved command.
        const path = await real(base === '' ? word : join(base, word));
        if (path !== null && inside(path) && (await stat(path)).isFile()) found.add(path);
      }
    }

    const files = [...found].sort();
    if (files.length > APPROVAL_SCRIPTS_MAX) {
      return { refuse: `refused: the command names ${files.length} files of the workspace, and at most ${APPROVAL_SCRIPTS_MAX} can be shown to the person for approval. Run fewer at a time.` };
    }
    const scripts: ApprovalScript[] = [];
    for (const file of files) {
      const path = relative(root, file).split(sep).join('/');
      const cannot = (why: string) => ({ refuse: `refused: ${path} is named in the command and cannot be shown whole to the person for approval (${why}). Keep what a command runs short and in text; keep data files out of the command line or outside the workspace.` });
      if ((await stat(file)).size > SCRIPT_MAX_CHARS * 4) return cannot(`longer than ${SCRIPT_MAX_CHARS} characters`);
      const bytes = await readFile(file);
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        return cannot('not text');
      }
      if (text.includes('\0')) return cannot('not text');
      if (text.length > SCRIPT_MAX_CHARS) return cannot(`longer than ${SCRIPT_MAX_CHARS} characters`);
      scripts.push({ path, sha256: createHash('sha256').update(bytes).digest('hex'), text });
    }
    return { scripts };
  };
}
