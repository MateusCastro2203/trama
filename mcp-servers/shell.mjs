#!/usr/bin/env node
// Runs a command line in a shell, as the person, on this computer.
//
// This is the one server with no fence: a command can read, change or delete
// anything the person can, and reach the internet. The only guard is the
// approval: the catalog makes run_command wait for the person every time,
// with the exact command and folder on the screen, and no bot can switch
// that off. Nothing here tries to tell a safe command from a dangerous one:
// such a filter would only look like a guard.

import { spawn } from 'node:child_process';
import { mkdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { intArg, requiredEnv, schema, serve, textArg, ToolError } from './lib/serve.mjs';

const KEEP_CHARS = 15_000;
const MAX_COMMAND_CHARS = 20_000;
// The approval card shows the call's arguments as JSON, cut at 2000 characters (TOOL_INPUT_MAX_CHARS in
// src/core/events.ts). A call that does not fit is refused: the person must be able to read all of it.
const MAX_SHOWN_CHARS = 1_900;
const dir = requiredEnv('shell', 'SHELL_DIR');
await mkdir(dir, { recursive: true, mode: 0o700 });
const workspace = await realpath(dir);

/** Process groups still running: none may outlive this server. */
const groups = new Set();
const killGroup = (pid) => {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
};
process.on('exit', () => groups.forEach(killGroup));

async function folderArg(args) {
  if (args.cwd === undefined) return workspace;
  const value = textArg(args, 'cwd', { max: 2_000 });
  try {
    if (!isAbsolute(value)) throw new Error('relative');
    const real = await realpath(value);
    if (!(await stat(real)).isDirectory()) throw new Error('not a folder');
    return real;
  } catch {
    throw new ToolError('cwd must be the absolute path of an existing folder');
  }
}

function run(command, cwd, seconds, signal) {
  return new Promise((resolve, reject) => {
    // The app's own switch must not reach what the command starts: an Electron app would open as Node.
    const { ELECTRON_RUN_AS_NODE: _switch, SHELL_DIR: _dir, ...env } = process.env;
    // A login shell, so the command finds what the person's own terminal finds (PATH from their profile).
    const child = spawn('/bin/zsh', ['-lc', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    groups.add(child.pid);
    let head = '';
    let tail = '';
    let dropped = 0;
    const take = (chunk) => {
      const text = chunk.toString('utf8');
      const room = KEEP_CHARS - head.length;
      head += text.slice(0, Math.max(room, 0));
      tail += text.slice(Math.max(room, 0));
      if (tail.length > KEEP_CHARS) {
        dropped += tail.length - KEEP_CHARS;
        tail = tail.slice(-KEEP_CHARS);
      }
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const output = () => `${head}${dropped > 0 ? `\n[${dropped} characters left out]\n` : ''}${tail}`.trimEnd();

    let stopped = null;
    const stop = (why) => {
      stopped ??= why;
      killGroup(child.pid);
    };
    const timer = setTimeout(() => stop(`stopped after ${seconds} s (time limit)`), seconds * 1_000);
    const onAbort = () => stop('cancelled');
    signal.addEventListener('abort', onAbort);
    if (signal.aborted) onAbort();

    let done = false;
    const finish = (code, killedBy) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      groups.delete(child.pid);
      const text = output();
      if (stopped !== null) reject(new ToolError(`${stopped}${text === '' ? '' : `\n${text}`}`));
      else resolve(`${code === null ? `ended by signal ${killedBy}` : `exit code ${code}`}${text === '' ? '' : `\n${text}`}`);
    };
    child.on('error', () => {
      done = true;
      clearTimeout(timer);
      reject(new ToolError('the shell could not be started'));
    });
    // "close" waits for the output to end. A job left in the background keeps it open, so after the
    // shell itself is gone the answer waits a moment more and then goes without it.
    child.on('close', (code, killedBy) => finish(code, killedBy));
    child.on('exit', (code, killedBy) => setTimeout(() => finish(code, killedBy), 500));
  });
}

serve({
  name: 'shell',
  tools: [
    {
      name: 'run_command',
      description:
        'Run a command line in a shell (zsh) on this computer, as the person. It starts in the workspace folder (where the files tools write) unless cwd says otherwise. Answers with the exit code and what was printed. Always waits for the person to approve: say in the conversation what the command is for.',
      inputSchema: schema({ command: { type: 'string' }, cwd: { type: 'string', description: 'Leave it out to run in the workspace, where the files tools write: that is not your own working folder. Give it only to run somewhere else: the absolute path of an existing folder.' }, timeout_seconds: { type: 'integer', description: '1 to 600; 60 when left out' } }, ['command']),
      async run(args, signal) {
        const command = textArg(args, 'command', { max: MAX_COMMAND_CHARS });
        if (JSON.stringify(args).length > MAX_SHOWN_CHARS) throw new ToolError('refused: too long to be shown whole for approval. Save it as a script with write_file and run the script: the person is shown the script before it runs.');
        if (command.trim() === '') throw new ToolError('command must have text');
        const seconds = intArg(args, 'timeout_seconds', { min: 1, max: 600, fallback: 60 });
        return run(command, await folderArg(args), seconds, signal);
      },
    },
  ],
});
