// What a call would destroy, read before the person is asked.
//
// The card of `notebook · replace_note` shows the new text, and the card of
// `delete_note` a name. Neither says what is lost. So the gateway reads the
// note as it is now and puts it on the approval request, marked `lost`. The
// same second look that guards a script guards this: a note that changed
// while the person was reading is not replaced or deleted.

import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { readShown, type Inspection, type Inspector } from './shell-scripts.ts';

/** The connector's own rule for a note's name (mcp-servers/lib/folder.mjs). Anything else it refuses by itself. */
const NOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.md$/;

export function createLostNoteInspector(options: { folder: string; server?: string; tools?: string[] }): Inspector {
  const server = options.server ?? 'notebook';
  const tools = options.tools ?? ['replace_note', 'delete_note'];

  return async (calledServer, calledTool, args) => {
    if (calledServer !== server || !tools.includes(calledTool) || args === null || typeof args !== 'object') return { scripts: [] };
    const { name } = args as { name?: unknown };
    if (typeof name !== 'string' || !NOTE_NAME.test(name)) return { scripts: [] };
    const file = join(options.folder, name);
    // Not there, or a link: the connector refuses the call, so there is nothing to lose.
    if ((await lstat(file).catch(() => null))?.isFile() !== true) return { scripts: [] };
    const shown = await readShown(file, name);
    if ('refuse' in shown) {
      return { refuse: `refused: ${name} cannot be shown whole to the person before it is lost (${shown.refuse}). The person can do this by hand, in the notebook folder.` };
    }
    return { scripts: [{ ...shown, use: 'lost' }] };
  };
}

/** Several inspectors as one: what each found, in order; the first refusal is the answer. */
export function eachInspector(...inspectors: Inspector[]): Inspector {
  return async (server, tool, args) => {
    const all: Inspection = { scripts: [] };
    for (const inspect of inspectors) {
      const found = await inspect(server, tool, args);
      if ('refuse' in found) return found;
      all.scripts.push(...found.scripts);
    }
    return all;
  };
}
