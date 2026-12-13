import { describe, expect, test } from 'vitest';
import { dmgPlan } from '../../src/package/dmg.ts';

describe('dmgPlan', () => {
  const plan = dmgPlan({ version: '1.0.0', arch: 'arm64', out: '/repo/out' });

  test('the file is named after the version and the kind of Mac', () => {
    expect(plan.file).toBe('/repo/out/Trama-1.0.0-arm64.dmg');
    expect(dmgPlan({ version: '1.2.3', arch: 'x64', out: '/o' }).file).toBe('/o/Trama-1.2.3-x64.dmg');
  });

  test('it holds the app and a way to drag it into Applications', () => {
    expect(plan.app).toBe('/repo/out/Trama-darwin-arm64/Trama.app');
    expect(plan.stage).toBe('/repo/out/dmg-stage');
    expect(plan.link).toEqual({ at: '/repo/out/dmg-stage/Applications', to: '/Applications' });
  });

  test('hdiutil is called with a list of arguments: compressed, read-only, replacing an old file', () => {
    expect(plan.command).toBe('/usr/bin/hdiutil');
    expect(plan.args).toEqual(['create', '-volname', 'Trama', '-srcfolder', '/repo/out/dmg-stage', '-fs', 'HFS+', '-format', 'UDZO', '-ov', '/repo/out/Trama-1.0.0-arm64.dmg']);
  });

  test.each(['', '1.0', '1.0.0; rm -rf', '../1.0.0', 'v1.0.0'])('a version that is not three numbers (%s) is refused: it goes into a file name', (version) => {
    expect(() => dmgPlan({ version, arch: 'arm64', out: '/o' })).toThrow();
  });
});
