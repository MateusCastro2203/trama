import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { AVATARS, avatarOf } from '../../src/registry/avatars.ts';
import { BotRegistry, InvalidBotError, type BotInput } from '../../src/registry/registry.ts';

describe('avatarOf', () => {
  test('there are eight avatars', () => {
    expect(AVATARS).toEqual(['ringed', 'moon', 'ocean', 'sun', 'ice', 'rust', 'comet', 'pulsar']);
  });

  test('the avatar a bot was given wins', () => {
    expect(avatarOf({ id: 'anything', avatar: 'comet' })).toBe('comet');
  });

  test('a bot with none gets one from its id, the same every time', () => {
    expect(avatarOf({ id: 'biscoito' })).toBe(avatarOf({ id: 'biscoito' }));
    expect(AVATARS).toContain(avatarOf({ id: 'biscoito' }));
  });

  test('different ids spread over seven of them: the ringed giant is only ever chosen, never drawn by lot', () => {
    const seen = new Set(Array.from({ length: 400 }, (_, i) => avatarOf({ id: `bot-${i}` })));
    expect([...seen].sort()).toEqual(AVATARS.filter((kind) => kind !== 'ringed').sort());
  });

  test('an avatar that is not in the list (a file edited by hand) falls back to the one from the id', () => {
    expect(avatarOf({ id: 'biscoito', avatar: 'nebula' as never })).toBe(avatarOf({ id: 'biscoito' }));
  });
});

describe('the avatar of a bot in the registry', () => {
  let dir: string;
  const file = () => join(dir, 'bots.json');
  const open = () => BotRegistry.open({ file: file(), defaults: [], engines: () => ({ fake: ['fast'] }), mcpServers: [] });
  const input: BotInput = { name: 'Helper', instructions: '', model: 'fake/fast', mcpServers: [] };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'trama-avatars-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('a bot is created with an avatar, and it is on disk', async () => {
    const registry = await open();
    expect((await registry.create({ ...input, avatar: 'ocean' })).avatar).toBe('ocean');
    expect((await open()).get('helper')?.avatar).toBe('ocean');
  });

  test('created without one: the field is not there at all', async () => {
    const bot = await (await open()).create(input);
    expect('avatar' in bot).toBe(false);
    expect(JSON.parse(await readFile(file(), 'utf8')).bots[0]).not.toHaveProperty('avatar');
  });

  test('an edit changes it; an edit that does not send it clears it', async () => {
    const registry = await open();
    await registry.create({ ...input, avatar: 'ocean' });
    expect((await registry.update('helper', { ...input, avatar: 'sun' })).avatar).toBe('sun');
    expect('avatar' in (await registry.update('helper', input))).toBe(false);
  });

  test('an unknown avatar is refused and names the field', async () => {
    const registry = await open();
    const failure = await registry.create({ ...input, avatar: 'nebula' as never }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(InvalidBotError);
    expect((failure as InvalidBotError).field).toBe('avatar');
    expect(registry.list()).toEqual([]);
  });

  test('a file written before avatars existed still opens', async () => {
    await writeFile(file(), JSON.stringify({ version: 1, bots: [{ id: 'old', name: 'Old', instructions: '', model: 'fake/fast', mcpServers: [] }] }));
    const bot = (await open()).get('old');
    expect(bot?.name).toBe('Old');
    expect(bot && 'avatar' in bot).toBe(false);
  });

  test('list hands out the avatar too', async () => {
    const registry = await open();
    await registry.create({ ...input, avatar: 'pulsar' });
    expect(registry.list()[0]?.avatar).toBe('pulsar');
  });
});
