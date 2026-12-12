#!/usr/bin/env node
// The system clipboard (macOS: pbpaste and pbcopy). Whatever was copied last
// may be a password: the catalog makes both tools wait for approval, always.

import { join } from 'node:path';
import { runProgram, schema, serve, SYSTEM_BIN_DIR, textArg } from './lib/serve.mjs';

const MAX_READ_CHARS = 20_000;
const MAX_WRITE_CHARS = 100_000;

serve({
  name: 'clipboard',
  tools: [
    {
      name: 'read_clipboard',
      description: 'Read the text now on the clipboard of this computer. Always waits for the person to approve.',
      inputSchema: schema({}),
      async run() {
        const text = await runProgram(join(SYSTEM_BIN_DIR, 'pbpaste'), []);
        return text.length > MAX_READ_CHARS ? `${text.slice(0, MAX_READ_CHARS)}\n[cut: ${text.length - MAX_READ_CHARS} more characters]` : text;
      },
    },
    {
      name: 'write_clipboard',
      description: 'Replace what is on the clipboard of this computer with a text. Always waits for the person to approve.',
      inputSchema: schema({ text: { type: 'string' } }, ['text']),
      async run(args) {
        const text = textArg(args, 'text', { max: MAX_WRITE_CHARS });
        await runProgram(join(SYSTEM_BIN_DIR, 'pbcopy'), [], { input: text });
        return `copied ${text.length} characters`;
      },
    },
  ],
});
