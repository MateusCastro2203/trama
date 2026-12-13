#!/usr/bin/env node
// The person's own notes: Markdown files in one folder of the data folder
// (NOTEBOOK_DIR). A bot can list, read, write, add to and delete them, and
// nothing outside that folder.

import { openFolder } from './lib/folder.mjs';
import { requiredEnv, schema, serve, textArg, ToolError } from './lib/serve.mjs';

const MAX_NOTE_CHARS = 200_000;
const MAX_READ_CHARS = 50_000;
const folder = await openFolder(requiredEnv('notebook', 'NOTEBOOK_DIR'), 'md');
const name = { type: 'string', description: 'File name ending in .md, for example ideas.md' };

const readAll = (noteName) => folder.read(noteName, MAX_NOTE_CHARS * 4);

serve({
  name: 'notebook',
  tools: [
    { name: 'list_notes', description: 'List the file names of all notes in the notebook.', inputSchema: schema({}), run: async () => (await folder.list()).join('\n') },
    {
      name: 'read_note',
      description: 'Read one note by its file name, as returned by list_notes.',
      inputSchema: schema({ name }, ['name']),
      async run(args) {
        const text = await readAll(args.name);
        return text.length > MAX_READ_CHARS ? `${text.slice(0, MAX_READ_CHARS)}\n[cut: ${text.length - MAX_READ_CHARS} more characters]` : text;
      },
    },
    {
      name: 'write_note',
      description: 'Create a new note. A note that already exists is not touched: add to it with append_note, or replace it with replace_note.',
      inputSchema: schema({ name, text: { type: 'string' } }, ['name', 'text']),
      async run(args) {
        const text = textArg(args, 'text', { min: 0, max: MAX_NOTE_CHARS });
        await folder.write(args.name, text, { only: 'new' }).catch((error) => {
          throw error instanceof ToolError && error.message === 'already exists' ? new ToolError('this note already exists: add to it with append_note, or replace it with replace_note') : error;
        });
        return `saved ${args.name}`;
      },
    },
    {
      name: 'append_note',
      description: 'Add text at the end of a note, on a new line. Creates the note if it does not exist.',
      inputSchema: schema({ name, text: { type: 'string' } }, ['name', 'text']),
      async run(args) {
        const text = textArg(args, 'text', { max: MAX_NOTE_CHARS });
        const before = await readAll(args.name).catch((error) => {
          if (error instanceof ToolError && error.message === 'not found') return null;
          throw error;
        });
        if (before === null) {
          await folder.write(args.name, text);
          return `created ${args.name}`;
        }
        if (before.length + text.length + 1 > MAX_NOTE_CHARS) throw new ToolError('the note would be too long');
        await folder.write(args.name, (before === '' || before.endsWith('\n') ? '' : '\n') + text, { append: true });
        return `added to ${args.name}`;
      },
    },
    {
      name: 'replace_note',
      description: 'Replace the whole text of a note that exists: what it said is lost. Always waits for the person to approve.',
      inputSchema: schema({ name, text: { type: 'string' } }, ['name', 'text']),
      async run(args) {
        await folder.write(args.name, textArg(args, 'text', { min: 0, max: MAX_NOTE_CHARS }), { only: 'existing' });
        return `replaced ${args.name}`;
      },
    },
    {
      name: 'delete_note',
      description: 'Delete one note for good. Always waits for the person to approve.',
      inputSchema: schema({ name }, ['name']),
      async run(args) {
        await folder.remove(args.name);
        return `deleted ${args.name}`;
      },
    },
  ],
});
