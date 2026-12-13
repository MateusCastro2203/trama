// Builds the disk image of the app `pnpm package` made: `pnpm dmg`.
// out/Trama-<version>-<arch>.dmg, and its SHA-256 for the release notes.
// No Apple signature and no notarization: the README says how to open it.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { dmgPlan } from '../src/package/dmg.ts';

const root = join(import.meta.dirname, '..');
if (process.platform !== 'darwin') {
  console.error('make-dmg: only macOS is supported');
  process.exit(1);
}
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
const plan = dmgPlan({ version, arch: process.env.TRAMA_ARCH ?? process.arch, out: join(root, 'out') });
if (!existsSync(plan.app)) {
  console.error(`make-dmg: ${plan.app} is not there; run pnpm package first`);
  process.exit(1);
}

rmSync(plan.stage, { recursive: true, force: true });
mkdirSync(plan.stage, { recursive: true });
try {
  // ditto keeps the signature, the links and the attributes of the app as they are.
  execFileSync('/usr/bin/ditto', [plan.app, join(plan.stage, 'Trama.app')]);
  symlinkSync(plan.link.to, plan.link.at);
  execFileSync(plan.command, plan.args, { stdio: ['ignore', 'ignore', 'inherit'] });
} finally {
  rmSync(plan.stage, { recursive: true, force: true });
}

console.log(plan.file);
console.log(`sha256 ${createHash('sha256').update(readFileSync(plan.file)).digest('hex')}`);
