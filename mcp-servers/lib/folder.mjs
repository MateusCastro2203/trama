// One folder of plain files a server may read and write. A name is a file
// name, never a path; a link is never followed, in or out.

import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { ToolError } from './serve.mjs';

export async function openFolder(dir, extension) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const root = await realpath(dir);
  const nameRe = new RegExp(`^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\\.${extension}$`);

  const pathOf = (name) => {
    if (typeof name !== 'string' || !nameRe.test(name)) throw new ToolError(`name must be a file name ending in .${extension}: letters, digits, dot, dash and underscore`);
    return join(root, name);
  };
  /** 'file', 'missing', or 'other' (a link, a folder, anything that is not a plain file). */
  const kindOf = async (path) => {
    try {
      return (await lstat(path)).isFile() ? 'file' : 'other';
    } catch {
      return 'missing';
    }
  };
  const openNoFollow = async (path, flags) => {
    try {
      return await open(path, flags | constants.O_NOFOLLOW, 0o600);
    } catch {
      throw new ToolError('not found');
    }
  };

  return {
    async list() {
      const names = [];
      for (const entry of (await readdir(root)).sort()) {
        if (nameRe.test(entry) && (await kindOf(join(root, entry))) === 'file') names.push(entry);
      }
      return names;
    },
    /** The file's text; refused over `maxBytes`. */
    async read(name, maxBytes) {
      const path = pathOf(name);
      if ((await kindOf(path)) !== 'file') throw new ToolError('not found');
      const handle = await openNoFollow(path, constants.O_RDONLY);
      try {
        if ((await handle.stat()).size > maxBytes) throw new ToolError('the file is too large to read');
        return await handle.readFile('utf8');
      } finally {
        await handle.close();
      }
    },
    /** Creates or replaces. `append`: adds at the end instead. `only`: 'new' refuses a name that exists, 'existing' one that does not. */
    async write(name, text, { append = false, only = null } = {}) {
      const path = pathOf(name);
      const kind = await kindOf(path);
      if (kind === 'other') throw new ToolError('that name is taken by something that is not a plain file');
      if (only === 'new' && kind === 'file') throw new ToolError('already exists');
      if (only === 'existing' && kind !== 'file') throw new ToolError('not found');
      // O_EXCL: a file that appears between the look and the open is still not replaced.
      const mode = only === 'new' ? constants.O_CREAT | constants.O_EXCL : only === 'existing' ? constants.O_TRUNC : constants.O_CREAT | (append ? constants.O_APPEND : constants.O_TRUNC);
      const handle = await open(path, constants.O_WRONLY | constants.O_NOFOLLOW | mode, 0o600).catch((error) => {
        throw new ToolError(error?.code === 'EEXIST' ? 'already exists' : 'not found');
      });
      try {
        await handle.writeFile(text, 'utf8');
      } finally {
        await handle.close();
      }
    },
    async remove(name) {
      const path = pathOf(name);
      if ((await kindOf(path)) !== 'file') throw new ToolError('not found');
      await unlink(path);
    },
  };
}
