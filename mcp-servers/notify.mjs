#!/usr/bin/env node
// A system notice with a text the bot wrote (macOS: osascript).
//
// The script is fixed. The message and the title travel as arguments of the
// script's `run`, never inside its text, so nothing a model writes is read
// as AppleScript. The fixed first argument keeps a message that starts with
// "-" from being read as an option of osascript.

import { join } from 'node:path';
import { runProgram, schema, serve, SYSTEM_BIN_DIR, textArg, ToolError } from './lib/serve.mjs';

const SCRIPT = ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 3 of argv)', '-e', 'end run', 'notice'];
const oneLine = (value) => value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();

serve({
  name: 'notify',
  tools: [
    {
      name: 'show_notice',
      description: 'Show a short system notification on this computer. Use it to tell the person something finished or needs them, not to hold a conversation.',
      inputSchema: schema({ message: { type: 'string', description: 'Up to 300 characters' }, title: { type: 'string', description: 'Up to 60 characters; "Trama" when left out' } }, ['message']),
      async run(args) {
        const message = oneLine(textArg(args, 'message', { max: 300 }));
        const title = oneLine(textArg(args, 'title', { max: 60, optional: true }) ?? 'Trama') || 'Trama';
        if (message === '') throw new ToolError('message must have text');
        await runProgram(join(SYSTEM_BIN_DIR, 'osascript'), [...SCRIPT, message, title]);
        return 'shown';
      },
    },
  ],
});
