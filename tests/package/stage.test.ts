import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { copyStage, stagedPackageJson, stageFiles } from '../../src/package/stage.ts';

let root: string;
const put = async (path: string, text = 'x') => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
};
const WANTED = [
  // The licence asks that its text go with every copy.
  'LICENSE',
  'config/default-bots.json',
  'config/mcp-servers.json',
  'config/notes-sample/segunda.md',
  'desktop/extras.mjs',
  'desktop/icon.icns',
  'desktop/main.mjs',
  'desktop/mcp-confirm.mjs',
  'desktop/preload.cjs',
  'desktop/runtime.mjs',
  'dist/core/main.mjs',
  'dist/web/assets/index-abc.js',
  'dist/web/index.html',
  'mcp-servers/notes.mjs',
  'package.json',
];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'trama-stage-'));
  for (const path of WANTED) await put(path);
  await put('package.json', JSON.stringify({ name: 'trama', productName: 'Trama', version: '0.1.0', private: true, type: 'module', main: 'desktop/main.mjs', scripts: { test: 'vitest' }, dependencies: { hono: '1' }, devDependencies: { electron: '1' } }));
  // Things that must stay out.
  for (const path of ['src/api/main.ts', 'tests/a.test.ts', 'docs/plans/p.md', 'node_modules/hono/index.js', 'scripts/package-app.ts', '.git/HEAD', '.env', 'web/src/App.tsx', 'desktop/runtime.d.mts', 'desktop/icon.svg', 'dist/core/other.mjs', 'out/old/Trama.app/x', 'README.md', 'CLAUDE.md', 'pnpm-lock.yaml', 'config/.DS_Store', 'bots.json', 'qi.yaml']) await put(path);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test('exactly what the app needs goes in, and nothing else', async () => {
  expect(await stageFiles(root)).toEqual(WANTED);
});

test('nothing from the source, the tests, the docs, the packages or a hidden file', async () => {
  const files = await stageFiles(root);
  for (const prefix of ['src/', 'tests/', 'docs/', 'node_modules/', 'scripts/', 'web/', 'out/']) expect(files.filter((file) => file.startsWith(prefix))).toEqual([]);
  expect(files.filter((file) => file.split('/').some((part) => part.startsWith('.')))).toEqual([]);
});

test('a piece that was not built is an error that names it, not an app that opens broken', async () => {
  await rm(join(root, 'dist/core/main.mjs'));
  await expect(stageFiles(root)).rejects.toThrow(/dist\/core\/main\.mjs/);
});

test('the package.json that goes in keeps five fields: no scripts, no dependencies', () => {
  expect(stagedPackageJson({ name: 'trama', productName: 'Trama', version: '0.1.0', private: true, type: 'module', main: 'desktop/main.mjs', scripts: { a: 'b' }, dependencies: { hono: '1' }, devDependencies: { electron: '1' } })).toEqual({
    name: 'trama',
    productName: 'Trama',
    version: '0.1.0',
    type: 'module',
    main: 'desktop/main.mjs',
  });
});

test('copyStage writes those files, and the reduced package.json, into an empty folder', async () => {
  const to = join(root, 'out', 'stage');
  await put('out/stage/stale.txt');
  expect(await copyStage(root, to)).toEqual(WANTED);
  expect(await stageFiles(to)).toEqual(WANTED);
  expect(Object.keys(JSON.parse(await readFile(join(to, 'package.json'), 'utf8')))).toEqual(['name', 'productName', 'version', 'type', 'main']);
  await expect(readFile(join(to, 'stale.txt'), 'utf8')).rejects.toThrow();
  expect(await readFile(join(to, 'mcp-servers/notes.mjs'), 'utf8')).toBe('x');
});

test('a link inside a folder of the app is refused and named: it would be left out, or point outside the app', async () => {
  await put('elsewhere/notes/a.md');
  await symlink(join(root, 'elsewhere/notes'), join(root, 'config/linked-notes'));
  await expect(stageFiles(root)).rejects.toThrow(/config\/linked-notes/);
});

test('a single file that is a link is refused too', async () => {
  await rm(join(root, 'desktop/preload.cjs'));
  await symlink(join(root, 'desktop/main.mjs'), join(root, 'desktop/preload.cjs'));
  await expect(stageFiles(root)).rejects.toThrow(/desktop\/preload\.cjs/);
});
