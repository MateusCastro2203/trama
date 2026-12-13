// What goes into the packaged app, and nothing else. The list is closed on
// purpose: a new folder in the repository never ends up inside the app by accident.

import { cp, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** Single files. Each one must exist: an app without one of them opens broken. */
const FILES = ['LICENSE', 'package.json', 'desktop/main.mjs', 'desktop/preload.cjs', 'desktop/runtime.mjs', 'desktop/mcp-confirm.mjs', 'desktop/extras.mjs', 'desktop/icon.icns', 'dist/core/main.mjs'];
/** Whole folders. Each one must exist and have something in it. */
const FOLDERS = ['dist/web', 'config', 'mcp-servers'];

async function walk(root: string, folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
    // Hidden files (.DS_Store, .env) never go in.
    if (entry.name.startsWith('.')) continue;
    const path = `${folder}/${entry.name}`;
    // A link would be skipped in silence, or copied as a link to somewhere outside the app.
    if (entry.isSymbolicLink()) throw new Error(`${path} is a link: the app takes real files only`);
    if (entry.isDirectory()) found.push(...(await walk(root, path)));
    else if (entry.isFile()) found.push(path);
  }
  return found;
}

/** Paths, relative to `root` and sorted, of every file the app is made of. */
export async function stageFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const file of FILES) {
    const info = await lstat(join(root, file)).catch(() => null);
    if (info?.isSymbolicLink()) throw new Error(`${file} is a link: the app takes real files only`);
    if (!info?.isFile()) throw new Error(`${file} is missing: build it before packaging`);
    files.push(file);
  }
  for (const folder of FOLDERS) {
    const inside = await walk(root, folder).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    });
    if (inside.length === 0) throw new Error(`${folder}/ is missing or empty: build it before packaging`);
    files.push(...inside);
  }
  return files.sort();
}

/** The app needs to know its name, version and entry; not how the project is built. */
export function stagedPackageJson(pkg: Record<string, unknown>): Record<string, unknown> {
  return { name: pkg.name, productName: pkg.productName, version: pkg.version, type: pkg.type, main: pkg.main };
}

/** Empties `to` and copies the app's files into it. Returns what was copied. */
export async function copyStage(root: string, to: string): Promise<string[]> {
  const files = await stageFiles(root);
  await rm(to, { recursive: true, force: true });
  for (const file of files) {
    await mkdir(dirname(join(to, file)), { recursive: true });
    if (file === 'package.json') {
      const pkg = JSON.parse(await readFile(join(root, file), 'utf8')) as Record<string, unknown>;
      await writeFile(join(to, file), `${JSON.stringify(stagedPackageJson(pkg), null, 2)}\n`);
    } else {
      await cp(join(root, file), join(to, file));
    }
  }
  return files;
}
