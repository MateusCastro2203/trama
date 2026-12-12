#!/usr/bin/env node
// Opens a web address, a file or a folder in the program the system uses for
// it (macOS: open). Opening can start a program, so:
//   - the catalog makes the tool wait for approval, always;
//   - only http and https addresses: another scheme can drive an app;
//   - a file that would run when opened (an executable, an app, a script, an
//     installer, a shortcut to an address) is refused.
// The list of such files cannot be complete. The approval is the real guard.

import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { runProgram, schema, serve, SYSTEM_BIN_DIR, textArg, ToolError } from './lib/serve.mjs';

const RUNS_WHEN_OPENED = new Set([
  'app', 'command', 'tool', 'sh', 'bash', 'zsh', 'csh', 'ksh', 'fish', 'py', 'rb', 'pl', 'php', 'js', 'mjs', 'cjs', 'jar', 'jnlp', 'exe', 'bat', 'cmd',
  'scpt', 'scptd', 'applescript', 'workflow', 'action', 'shortcut', 'terminal', 'pkg', 'mpkg', 'dmg', 'iso', 'webloc', 'inetloc', 'fileloc', 'url',
  'prefpane', 'osax', 'qlgenerator', 'plugin', 'bundle', 'kext', 'saver', 'mobileconfig', 'configprofile', 'service', 'wflow', 'alfredworkflow',
]);
const refuse = () => new ToolError('refused: only an http(s) address, or an existing file or folder that does not run when opened');

async function targetOf(value) {
  if (/^https?:\/\//i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw refuse();
    }
    if (url.hostname === '' || url.username !== '' || url.password !== '') throw refuse();
    return url.href;
  }
  if (!isAbsolute(value)) throw refuse();
  let real;
  let info;
  try {
    // The real path: a link is judged by what it points at.
    real = await realpath(value);
    info = await stat(real);
  } catch {
    throw refuse();
  }
  const runs = real.split(sep).some((part) => part.includes('.') && RUNS_WHEN_OPENED.has(part.slice(part.lastIndexOf('.') + 1).toLowerCase()));
  if (runs || (!info.isFile() && !info.isDirectory()) || (info.isFile() && (info.mode & 0o111) !== 0)) throw refuse();
  return real;
}

serve({
  name: 'open',
  tools: [
    {
      name: 'open_in_system',
      description: 'Open an http(s) address in the browser, or a file or folder (absolute path) in its usual program, on this computer. Always waits for the person to approve.',
      inputSchema: schema({ target: { type: 'string', description: 'https://… or an absolute path' } }, ['target']),
      async run(args) {
        const target = await targetOf(textArg(args, 'target', { max: 2_000 }));
        await runProgram(join(SYSTEM_BIN_DIR, 'open'), ['--', target]);
        return `opened ${target}`;
      },
    },
  ],
});
