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
// What this does not do: read a shell. It only finds names (and the files a
// `*.py` in the last part of a name takes). A file reached through a variable, a script that imports another, a `make` that reads its
// Makefile unnamed: none of those is seen. The command itself stays on the
// card, as before.

import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { APPROVAL_SCRIPT_MAX_CHARS, APPROVAL_SCRIPTS_MAX, type ApprovalScript } from '../core/events.ts';

export const SCRIPT_MAX_CHARS = APPROVAL_SCRIPT_MAX_CHARS;
// More than a command the shell connector accepts can hold: reaching either is a refusal, never a partial look.
const MAX_WORDS = 2_000;
const MAX_FOLDERS = 16;
const MAX_FOLDER_ENTRIES = 2_000;

/** What to show on the card, or why the call cannot go on. */
export type Inspection = { scripts: ApprovalScript[] } | { refuse: string };
export type Inspector = (server: string, tool: string, args: unknown) => Promise<Inspection>;

const SEPARATORS = new Set([' ', '\t', '\n', '\r', ';', '&', '|', '(', ')', '<', '`', '$', '{', '}']);
/** Characters a text can hold that draw nothing, move the cursor or break a line for an interpreter but not on the card. */
const MISLEADING = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u2028\u2029]|\r(?!\n)/;
const GLOB = /[*?[]/;

/**
 * The words of a command line that could be file names. Not a shell parser:
 * it cuts at spaces and at the signs that join commands, reads `\x` as x, and
 * drops the word after `>`, which is where a command writes, not what it runs
 * (`<>` reads, so its word stays).
 * `quotes`: keep what is inside quotes as one word.
 */
function wordsOf(command: string, quotes: boolean): string[] {
  const words: string[] = [];
  let word = '';
  let quote: string | null = null;
  let isOutput = false;
  let escaped = false;
  let previous = '';
  const flush = () => {
    if (word === '') return;
    if (!isOutput) words.push(word);
    isOutput = false;
    word = '';
  };
  for (const char of command) {
    if (escaped) {
      escaped = false;
      // A backslash before a line end joins the two lines.
      if (char !== '\n') word += char;
    } else if (char === '\\' && quote !== "'") escaped = true;
    else if (quote !== null) {
      if (char === quote) quote = null;
      else word += char;
    } else if (char === "'" || char === '"') {
      if (quotes) quote = char;
      else flush();
    } else if (char === '>') {
      flush();
      isOutput = previous !== '<';
    } else if (SEPARATORS.has(char)) flush();
    else word += char;
    previous = char;
  }
  flush();
  return words;
}

/** A word and the names that may be glued inside it: `--file=x`, `-fx`, `a.jar:.`, `@x`, `a,b`. */
function namesIn(word: string): string[] {
  const names = [word, ...word.split(/[:@=,]/)];
  if (/^-[^-]/.test(word)) names.push(word.slice(2));
  for (const name of [...names]) {
    if (name.startsWith('~+/')) names.push(name.slice(3));
    else if (name.startsWith('~/')) names.push(join(homedir(), name.slice(2)));
  }
  return names.filter((name) => name !== '' && !name.includes('\0'));
}

/** `*.py` as a test for one file name. Only `*`, `?` and `[...]`; a name starting with a dot is not matched, as in a shell. */
function globTest(pattern: string): (name: string) => boolean {
  let source = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i]!;
    const close = char === '[' ? pattern.indexOf(']', i + 2) : -1;
    if (char === '*') source += '.*';
    else if (char === '?') source += '.';
    else if (close > 0) {
      const body = pattern.slice(i + 1, close).replace(/\\/g, '\\\\').replace(/^!/, '^');
      source += `[${body}]`;
      i = close;
    } else source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  let test: RegExp;
  try {
    test = new RegExp(`^${source}$`, 's');
  } catch {
    return () => false;
  }
  return (name) => !name.startsWith('.') && test.test(name);
}

/** A file as the card shows it, or why it cannot be shown whole. */
export async function readShown(file: string, path: string): Promise<ApprovalScript | { refuse: string }> {
  if ((await stat(file)).size > SCRIPT_MAX_CHARS * 4) return { refuse: `longer than ${SCRIPT_MAX_CHARS} characters` };
  const bytes = await readFile(file);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { refuse: 'not text' };
  }
  // A lone carriage return or a line separator starts a new line for Python or JavaScript and none on the card.
  if (MISLEADING.test(text)) return { refuse: 'it has control characters, so it could read differently from what it is' };
  if (text.length > SCRIPT_MAX_CHARS) return { refuse: `longer than ${SCRIPT_MAX_CHARS} characters` };
  return { path, sha256: createHash('sha256').update(bytes).digest('hex'), text };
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
    const isFolder = async (path: string) => (await stat(path).catch(() => null))?.isDirectory() === true;
    const start = typeof cwd === 'string' && isAbsolute(cwd) ? ((await real(cwd)) ?? root) : root;
    const tooMuch = { refuse: 'refused: this command is too long in words or folders for what it would run to be checked. Put it in a script file and run the script.' };

    const words = [...new Set([...wordsOf(command, true), ...wordsOf(command, false)])];
    if (words.length > MAX_WORDS) return tooMuch;
    const names = [...new Set(words.flatMap(namesIn))];

    // A name may be meant from where the command starts, or from a folder the command names
    // (`cd sub && node x.mjs`), which may itself be meant from another one (`cd sub && cd ..`).
    const bases = [start];
    for (const name of names) {
      for (const base of isAbsolute(name) ? [''] : [...bases]) {
        const folder = await real(base === '' ? name : join(base, name));
        if (folder !== null && (folder === root || inside(folder)) && !bases.includes(folder) && (await isFolder(folder))) bases.push(folder);
      }
      if (bases.length > MAX_FOLDERS) return tooMuch;
    }

    const found = new Set<string>();
    // The real path: a link out of the workspace is a file outside it, which a bot cannot write without an approved command.
    const take = async (path: string) => {
      const file = await real(path);
      if (file !== null && inside(file) && (await stat(file).catch(() => null))?.isFile() === true) found.add(file);
    };
    for (const name of names) {
      for (const base of isAbsolute(name) ? [''] : bases) {
        const path = base === '' ? name : join(base, name);
        await take(path);
        if (!GLOB.test(basename(path))) continue;
        // `*.py`: every file of that folder the pattern takes, as the shell would hand them to the program.
        const folder = await real(dirname(path));
        if (folder === null || !(folder === root || inside(folder))) continue;
        const entries = await readdir(folder).catch(() => [] as string[]);
        if (entries.length > MAX_FOLDER_ENTRIES) return tooMuch;
        const matches = globTest(basename(path));
        for (const entry of entries) if (matches(entry)) await take(join(folder, entry));
      }
    }

    const files = [...found].sort();
    if (files.length > APPROVAL_SCRIPTS_MAX) {
      return { refuse: `refused: the command names ${files.length} files of the workspace, and at most ${APPROVAL_SCRIPTS_MAX} can be shown to the person for approval. Run fewer at a time.` };
    }
    const scripts: ApprovalScript[] = [];
    for (const file of files) {
      const path = relative(root, file).split(sep).join('/');
      const shown = await readShown(file, path);
      if ('refuse' in shown) {
        return { refuse: `refused: ${path} is named in the command and cannot be shown whole to the person for approval (${shown.refuse}). Keep what a command runs short and in text; keep data files out of the command line or outside the workspace.` };
      }
      scripts.push(shown);
    }
    return { scripts };
  };
}
