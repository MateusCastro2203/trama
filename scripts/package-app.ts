// Builds Trama.app for this Mac: `pnpm package` (or `node scripts/package-app.ts --out <folder>`).
// No Apple signature, no notarization, no installer: an app for the machine that built it.
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { packager } from '@electron/packager';
import { copyStage } from '../src/package/stage.ts';

const root = join(import.meta.dirname, '..');
const outFlag = process.argv.indexOf('--out');
const out = outFlag > 0 && process.argv[outFlag + 1] ? resolve(process.argv[outFlag + 1]!) : join(root, 'out');
const run = (command: string, args: string[]) => execFileSync(command, args, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });

if (process.platform !== 'darwin') {
  console.error('package-app: only macOS is supported');
  process.exit(1);
}

// 0. The app of an earlier run goes first: if a step below fails, nothing old is left looking current.
// TRAMA_ARCH=x64 builds for an Intel Mac from an Apple one (and the other way round).
const arch = (process.env.TRAMA_ARCH ?? process.arch) as 'arm64' | 'x64';
if (arch !== 'arm64' && arch !== 'x64') {
  console.error(`package-app: unknown architecture ${arch}`);
  process.exit(1);
}
rmSync(join(out, `Trama-darwin-${arch}`), { recursive: true, force: true });

// 1. The two things that are built: the window and the core in one file.
run('pnpm', ['build:web']);
run('pnpm', ['build:core']);

// 2. A folder with only what the app is made of.
const stage = join(out, 'stage');
const files = await copyStage(root, stage);

// 3. Electron around it. No asar: the core starts processes from files of the
//    app (mcp-servers/notes.mjs) and hands them folders (config/notes-sample).
const electronVersion = (JSON.parse(readFileSync(join(root, 'node_modules/electron/package.json'), 'utf8')) as { version: string }).version;
const [folder] = await packager({
  dir: stage,
  out,
  name: 'Trama',
  appBundleId: 'dev.trama.app',
  icon: join(root, 'desktop/icon.icns'),
  platform: 'darwin',
  arch,
  electronVersion,
  asar: false,
  prune: false,
  overwrite: true,
  quiet: true,
});
const appPath = join(folder!, 'Trama.app');

// 4. A local signature (no Apple account): what the packager leaves is the
//    linker's own, which does not cover the files that were added.
try {
  run('codesign', ['--force', '--deep', '--sign', '-', appPath]);
} catch (error) {
  rmSync(folder!, { recursive: true, force: true });
  throw error;
}

console.log(`${files.length} files staged`);
console.log(appPath);
