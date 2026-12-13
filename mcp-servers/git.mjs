#!/usr/bin/env node
// Reads a git repository on this computer: status, history, differences.
// It never changes one: there is no tool for it.
//
// The repository is whatever folder the bot names, so the catalog makes every
// tool wait for approval: the person sees the path before anything is read.
//
// A repository can configure programs for git to run (an external diff, a
// text conversion, a file monitor, hooks). Those are switched off on every
// command: reading a repository must not run what is inside it. A
// repository that names a filter, a signature program, another work folder
// or an included file in its own configuration is refused: those cannot be
// switched off from outside.

import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { intArg, runProgram, schema, serve, SYSTEM_BIN_DIR, textArg, ToolError } from './lib/serve.mjs';

const MAX_OUTPUT_CHARS = 30_000;
const GIT = join(SYSTEM_BIN_DIR, 'git');
const SAFE = ['--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat', '-c', 'color.ui=never', '-c', 'core.quotePath=false', '-c', 'log.showSignature=false'];
// What the flags above cannot switch off, because git reads it by a name the repository chooses (a filter), or
// because it changes which folder is read (core.worktree) or brings in more configuration (include).
const REFUSED_CONFIG = /^(filter\.|gpg\.|include\.|includeif\.|core\.worktree$)/i;
const ENV = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_EXTERNAL_DIFF: '', GIT_PAGER: 'cat' };
const repo = { type: 'string', description: 'Absolute path of the repository folder' };

async function repoArg(args) {
  const value = textArg(args, 'repo', { max: 2_000 });
  if (!isAbsolute(value)) throw new ToolError('repo must be an absolute path');
  let real;
  try {
    real = await realpath(value);
    if (!(await stat(real)).isDirectory()) throw new Error('not a folder');
  } catch {
    throw new ToolError('repo is not a folder on this computer');
  }
  return real;
}

async function git(args, command) {
  const folder = await repoArg(args);
  const run = (rest) => runProgram(GIT, ['-C', folder, ...SAFE, ...rest], { env: ENV, timeoutMs: 15_000, maxOutput: MAX_OUTPUT_CHARS * 4 });
  try {
    await run(['rev-parse', '--git-dir']);
  } catch (error) {
    throw error instanceof ToolError && error.message === 'not available on this system' ? error : new ToolError('repo is not a git repository');
  }
  // Asked without the safe flags on purpose: only what the repository's own file says.
  const own = await runProgram(GIT, ['-C', folder, '--no-pager', 'config', '--local', '--name-only', '--list'], { env: ENV, timeoutMs: 15_000, maxOutput: 200_000 }).catch(() => null);
  if (own === null) throw new ToolError("the repository's own configuration could not be read, so it was not opened");
  const refused = own.split('\n').find((key) => REFUSED_CONFIG.test(key.trim()));
  if (refused !== undefined) {
    throw new ToolError(`not read: this repository sets "${refused.trim().slice(0, 80)}" in its own configuration, which can make git run a program or read another folder. Reading a repository must not run what is inside it.`);
  }
  const output = (await run(command)).trimEnd();
  return output.length > MAX_OUTPUT_CHARS ? `${output.slice(0, MAX_OUTPUT_CHARS)}\n[cut: ${output.length - MAX_OUTPUT_CHARS} more characters]` : output;
}

serve({
  name: 'git',
  tools: [
    { name: 'git_status', description: 'The branch and the changed, staged and untracked files of a repository. Always waits for the person to approve.', inputSchema: schema({ repo }, ['repo']), run: (args) => git(args, ['status', '--short', '--branch', '--ignore-submodules=all']) },
    {
      name: 'git_log',
      description: 'The latest commits of a repository: hash, date, author, subject. Always waits for the person to approve.',
      inputSchema: schema({ repo, count: { type: 'integer', description: '1 to 50; 10 when left out' } }, ['repo']),
      run: (args) => git(args, ['log', '-n', String(intArg(args, 'count', { min: 1, max: 50, fallback: 10 })), '--date=short', '--pretty=format:%h %ad %an %s']),
    },
    {
      name: 'git_diff',
      description: 'The changes not yet committed in a repository; staged: true shows what is staged instead. Always waits for the person to approve.',
      inputSchema: schema({ repo, staged: { type: 'boolean' } }, ['repo']),
      run: async (args) => (await git(args, ['diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', ...(args.staged === true ? ['--cached'] : [])])) || '(no changes)',
    },
  ],
});
