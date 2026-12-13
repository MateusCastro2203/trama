// What the person says about themselves and asks of every bot, and the limits they set.
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { composeInstructions, DEFAULT_PROFILE, InvalidProfileError, Profile } from '../../src/registry/profile.ts';

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'trama-profile-'));
  file = join(dir, 'settings.json');
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const field = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    if (error instanceof InvalidProfileError) return error.field;
    throw error;
  }
  return 'accepted';
};

describe('Profile', () => {
  test('with no file: empty texts and the limits the core always had', async () => {
    const profile = await Profile.open({ file });
    expect(profile.get()).toEqual({ name: '', about: '', rules: '', approvalMinutes: 5, toolMinutes: 1, scheduledRunsPerDay: 48 });
    expect(DEFAULT_PROFILE).toEqual(profile.get());
  });

  test('a change is kept, written for the owner only, and read back by the next start', async () => {
    const profile = await Profile.open({ file });
    expect(await profile.update({ name: 'Ana', approvalMinutes: 10 })).toEqual({ name: 'Ana', about: '', rules: '', approvalMinutes: 10, toolMinutes: 1, scheduledRunsPerDay: 48 });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, profile: { name: 'Ana', about: '', rules: '', approvalMinutes: 10, toolMinutes: 1, scheduledRunsPerDay: 48 } });
    expect((await Profile.open({ file })).get().name).toBe('Ana');
  });

  test('text is kept as typed, line breaks included', async () => {
    const profile = await Profile.open({ file });
    expect((await profile.update({ about: '  I code.\nI like tea.  ', rules: 'Be brief.\n' })).about).toBe('  I code.\nI like tea.  ');
  });

  test.each([
    ['a name with two lines', { name: 'a\nb' }, 'name'],
    ['a name over 80 characters', { name: 'x'.repeat(81) }, 'name'],
    ['about over 2000 characters', { about: 'x'.repeat(2001) }, 'about'],
    ['rules over 4000 characters', { rules: 'x'.repeat(4001) }, 'rules'],
    ['a name that is not text', { name: 7 }, 'name'],
    ['approval of zero minutes', { approvalMinutes: 0 }, 'approvalMinutes'],
    ['approval over an hour', { approvalMinutes: 61 }, 'approvalMinutes'],
    ['approval of half a minute', { approvalMinutes: 0.5 }, 'approvalMinutes'],
    ['tools over fifteen minutes', { toolMinutes: 16 }, 'toolMinutes'],
    ['a field that does not exist', { colour: 'red' }, 'body'],
    ['something that is not an object', 'text', 'body'],
  ])('%s is refused, and nothing changes', async (_label, change, expected) => {
    const profile = await Profile.open({ file });
    expect(await field(() => profile.update(change as never))).toBe(expected);
    expect(profile.get()).toEqual(DEFAULT_PROFILE);
  });

  test('a file that cannot be read is set aside, and the core starts with the defaults', async () => {
    await writeFile(file, '{ not json');
    const profile = await Profile.open({ file });
    expect(profile.get()).toEqual(DEFAULT_PROFILE);
    expect(await readFile(`${file}.broken`, 'utf8')).toBe('{ not json');
  });

  test('a file with a value out of range is set aside whole', async () => {
    await writeFile(file, JSON.stringify({ version: 1, profile: { ...DEFAULT_PROFILE, approvalMinutes: 999 } }));
    expect((await Profile.open({ file })).get()).toEqual(DEFAULT_PROFILE);
  });

  test('a write that fails leaves what was in memory', async () => {
    const profile = await Profile.open({ file: join(dir, 'a-file', 'settings.json') });
    await writeFile(join(dir, 'a-file'), 'in the way');
    await expect(profile.update({ name: 'Ana' })).rejects.toThrow();
    expect(profile.get().name).toBe('');
  });
});

describe('composeInstructions', () => {
  test('with nothing said, the bot\'s instructions are untouched: its engine session goes on', () => {
    expect(composeInstructions('be brief', { name: '', about: '', rules: '' })).toBe('be brief');
    expect(composeInstructions('be brief', { name: ' ', about: '\n', rules: '  ' })).toBe('be brief');
  });

  test('the bot\'s own instructions come first and win; the person and the shared rules follow', () => {
    const text = composeInstructions('be brief', { name: 'Ana', about: 'I code in Go.', rules: 'Answer in Portuguese.' });
    expect(text.startsWith('be brief\n\n')).toBe(true);
    expect(text).toContain('Name: Ana');
    expect(text).toContain('I code in Go.');
    expect(text).toContain('Answer in Portuguese.');
    expect(text.indexOf('I code in Go.')).toBeLessThan(text.indexOf('Answer in Portuguese.'));
    expect(text).toMatch(/your own instructions above.*win/i);
  });

  test('only what was filled in appears', () => {
    const text = composeInstructions('x', { name: '', about: '', rules: 'Cite sources.' });
    expect(text).not.toContain('Name:');
    expect(text).not.toMatch(/about the person/i);
    expect(text).toContain('Cite sources.');
  });
});

describe('the daily cap of scheduled runs', () => {
  test('a settings file written before it existed still opens, with the default', async () => {
    await writeFile(file, JSON.stringify({ version: 1, profile: { name: 'Ana', about: '', rules: '', approvalMinutes: 7, toolMinutes: 2 } }));
    const profile = await Profile.open({ file });
    expect(profile.get()).toEqual({ name: 'Ana', about: '', rules: '', approvalMinutes: 7, toolMinutes: 2, scheduledRunsPerDay: 48 });
    await expect(stat(`${file}.broken`)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  test('it is kept, and refused outside 1 to 200', async () => {
    const profile = await Profile.open({ file });
    expect(DEFAULT_PROFILE.scheduledRunsPerDay).toBe(48);
    expect(await field(() => profile.update({ scheduledRunsPerDay: 0 }))).toBe('scheduledRunsPerDay');
    expect(await field(() => profile.update({ scheduledRunsPerDay: 201 }))).toBe('scheduledRunsPerDay');
    expect(await field(() => profile.update({ scheduledRunsPerDay: 1.5 }))).toBe('scheduledRunsPerDay');
    await profile.update({ scheduledRunsPerDay: 200 });
    expect((await Profile.open({ file })).get().scheduledRunsPerDay).toBe(200);
  });
});
