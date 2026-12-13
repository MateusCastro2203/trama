#!/usr/bin/env node
// Files in the workspace: one folder of the data folder (FILES_DIR) where a
// bot may keep scripts and what they produce. Reading, writing and editing
// there need no approval, because nothing outside that folder can be reached:
// see lib/tree.mjs. The shell server starts its commands in the same folder.

import { intArg, requiredEnv, schema, serial, serve, textArg, ToolError } from './lib/serve.mjs';
import { openTree } from './lib/tree.mjs';

const MAX_READ_BYTES = 5_000_000;
const MAX_WRITE_CHARS = 1_000_000;
const MAX_LINE_CHARS = 2_000;
const tree = await openTree(requiredEnv('files', 'FILES_DIR'));
const path = { type: 'string', description: 'Path inside the workspace, such as scripts/report.py' };

async function readText(filePath) {
  const bytes = await tree.read(filePath, MAX_READ_BYTES);
  if (bytes.subarray(0, 8_000).includes(0)) throw new ToolError('that file is not text');
  return bytes.toString('utf8');
}

const oneEdit = serial();

serve({
  name: 'files',
  tools: [
    {
      name: 'list_folder',
      description: 'List the files and folders (marked with "/") of the workspace, or of a folder inside it.',
      inputSchema: schema({ path }),
      async run(args) {
        const names = await tree.list(args.path);
        return names.length === 0 ? '(empty)' : names.join('\n');
      },
    },
    {
      name: 'read_file',
      description: 'Read a text file of the workspace, each line with its number. At most 2000 lines a call; from_line continues.',
      inputSchema: schema({ path, from_line: { type: 'integer' }, lines: { type: 'integer' } }, ['path']),
      async run(args) {
        const from = intArg(args, 'from_line', { min: 1, max: 10_000_000, fallback: 1 });
        const count = intArg(args, 'lines', { min: 1, max: 2_000, fallback: 500 });
        const all = (await readText(args.path)).split('\n');
        if (all.at(-1) === '') all.pop();
        const shown = all.slice(from - 1, from - 1 + count).map((line, index) => `${from + index}\t${line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line}`);
        const left = all.length - (from - 1 + count);
        if (left > 0) shown.push(`[${left} more lines; call again with from_line: ${from + count}]`);
        return shown.join('\n');
      },
    },
    {
      name: 'write_file',
      description: 'Create a file in the workspace, or replace all of its text. Folders on the way are created.',
      inputSchema: schema({ path, text: { type: 'string' } }, ['path', 'text']),
      async run(args) {
        await tree.write(args.path, textArg(args, 'text', { min: 0, max: MAX_WRITE_CHARS }));
        return `saved ${args.path}`;
      },
    },
    {
      name: 'edit_file',
      description: 'Replace one exact piece of text in a file of the workspace. old_text must appear exactly once: give enough of the text around it.',
      inputSchema: schema({ path, old_text: { type: 'string' }, new_text: { type: 'string' } }, ['path', 'old_text', 'new_text']),
      // One edit at a time: an edit reads, changes and writes, and two at once would lose one.
      run: (args) => oneEdit(async () => {
        const oldText = textArg(args, 'old_text', { max: MAX_WRITE_CHARS });
        const newText = textArg(args, 'new_text', { min: 0, max: MAX_WRITE_CHARS });
        const pieces = (await readText(args.path)).split(oldText);
        if (pieces.length === 1) throw new ToolError('old_text was not found in the file');
        if (pieces.length > 2) throw new ToolError(`old_text was found ${pieces.length - 1} times; give more of the text around it`);
        // Joined, not String.replace: "$&" in the new text is text, not a pattern.
        const text = pieces.join(newText);
        if (text.length > MAX_WRITE_CHARS) throw new ToolError('the file would be too long');
        await tree.write(args.path, text);
        return `edited ${args.path}`;
      }),
    },
    {
      name: 'delete_file',
      description: 'Delete one file of the workspace for good. Always waits for the person to approve.',
      inputSchema: schema({ path }, ['path']),
      async run(args) {
        await tree.remove(args.path);
        return `deleted ${args.path}`;
      },
    },
  ],
});
