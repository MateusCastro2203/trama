// One folder, with folders inside, that a server may read and write. A path
// is relative, made of plain names; nothing starting with a dot; a link is
// never followed, neither the file nor a folder on the way to it.

import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { ToolError } from './serve.mjs';

const SEGMENT_RE = /^[A-Za-z0-9_](?:[A-Za-z0-9 ._-]{0,98}[A-Za-z0-9_-])?$/;
const MAX_DEPTH = 10;
const BAD_PATH = 'path must be relative to the workspace, made of plain names separated by "/": no "..", nothing starting with a dot';

export async function openTree(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const root = await realpath(dir);

  const segmentsOf = (path) => {
    if (typeof path !== 'string' || path.length === 0 || path.length > 400) throw new ToolError(BAD_PATH);
    const segments = path.split('/');
    if (segments.length > MAX_DEPTH || !segments.every((segment) => SEGMENT_RE.test(segment))) throw new ToolError(BAD_PATH);
    return segments;
  };
  const kindOf = async (path) => {
    try {
      const info = await lstat(path);
      return info.isFile() ? 'file' : info.isDirectory() ? 'folder' : 'other';
    } catch {
      return 'missing';
    }
  };
  /** Walks the folders of a path one by one. `create`: makes the missing ones. Returns the full path of the last name. */
  async function locate(path, { create = false } = {}) {
    const segments = segmentsOf(path);
    let current = root;
    for (const segment of segments.slice(0, -1)) {
      current = join(current, segment);
      const kind = await kindOf(current);
      if (kind === 'missing' && create) await mkdir(current, { mode: 0o700 });
      else if (kind !== 'folder') throw new ToolError(kind === 'missing' ? 'not found' : 'refused: a part of that path is not a plain folder');
    }
    return join(current, segments.at(-1));
  }
  const openNoFollow = async (path, flags) => {
    try {
      return await open(path, flags | constants.O_NOFOLLOW, 0o600);
    } catch {
      throw new ToolError('not found');
    }
  };

  return {
    root,
    /** Names in a folder: plain files, and folders with "/" after them. `path` undefined is the root. */
    async list(path) {
      const folder = path === undefined ? root : await locate(path);
      if ((await kindOf(folder)) !== 'folder') throw new ToolError('not found');
      const names = [];
      for (const entry of (await readdir(folder)).sort()) {
        if (!SEGMENT_RE.test(entry)) continue;
        const kind = await kindOf(join(folder, entry));
        if (kind === 'file') names.push(entry);
        else if (kind === 'folder') names.push(`${entry}/`);
      }
      return names;
    },
    async read(path, maxBytes) {
      const file = await locate(path);
      if ((await kindOf(file)) !== 'file') throw new ToolError('not found');
      const handle = await openNoFollow(file, constants.O_RDONLY);
      try {
        if ((await handle.stat()).size > maxBytes) throw new ToolError('the file is too large to read');
        return await handle.readFile();
      } finally {
        await handle.close();
      }
    },
    async write(path, text) {
      segmentsOf(path);
      const file = await locate(path, { create: true });
      const kind = await kindOf(file);
      if (kind !== 'file' && kind !== 'missing') throw new ToolError('refused: that name is taken by something that is not a plain file');
      const handle = await openNoFollow(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC);
      try {
        await handle.writeFile(text, 'utf8');
      } finally {
        await handle.close();
      }
    },
    async remove(path) {
      const file = await locate(path);
      if ((await kindOf(file)) !== 'file') throw new ToolError('not found (only a file can be deleted)');
      await unlink(file);
    },
  };
}
