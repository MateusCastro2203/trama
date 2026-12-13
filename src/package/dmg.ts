// The disk image a person downloads: Trama.app and a link to Applications.
// Only the plan is here, as plain values, so it can be tested; scripts/make-dmg.ts runs it.

import { join } from 'node:path';

export type DmgPlan = {
  /** The app that `pnpm package` built. */
  app: string;
  /** A folder with what the image holds. */
  stage: string;
  link: { at: string; to: string };
  file: string;
  command: string;
  args: string[];
};

const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/;

export function dmgPlan(options: { version: string; arch: string; out: string }): DmgPlan {
  if (!VERSION_RE.test(options.version)) throw new Error(`not a version: ${options.version}`);
  if (!/^[a-z0-9]+$/.test(options.arch)) throw new Error(`not an architecture: ${options.arch}`);
  const stage = join(options.out, 'dmg-stage');
  const file = join(options.out, `Trama-${options.version}-${options.arch}.dmg`);
  return {
    app: join(options.out, `Trama-darwin-${options.arch}`, 'Trama.app'),
    stage,
    link: { at: join(stage, 'Applications'), to: '/Applications' },
    file,
    command: '/usr/bin/hdiutil',
    args: ['create', '-volname', 'Trama', '-srcfolder', stage, '-fs', 'HFS+', '-format', 'UDZO', '-ov', file],
  };
}
