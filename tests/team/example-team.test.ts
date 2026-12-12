import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { BotLimitError, BotRegistry, MAX_BOTS, type BotConfig } from '../../src/registry/registry.ts';
import { installTeam, loadExampleTeam, type TeamFile } from '../../src/team/example-team.ts';

const TEAM = join(process.cwd(), 'config/example-team.json');
const NOTES = join(process.cwd(), 'config/notes-sample');
const plain = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

let dir: string;
let registry: BotRegistry;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cookies-team-'));
  registry = await BotRegistry.open({
    file: join(dir, 'bots.json'),
    defaults: [],
    engines: () => ({ claude: ['haiku', 'fable'], fake: ['fast'] }),
    mcpServers: ['notes'],
  });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
const install = (team: TeamFile, variant = { suffix: '', model: null as string | null }) =>
  installTeam(team, variant, { existing: () => registry.list(), create: (input) => registry.create(input) });

describe('the example team file', () => {
  test('holds a coordinator that delegates, a collector that reads notes and a writer with no tools', async () => {
    const team = await loadExampleTeam(TEAM);
    expect(team.bots.map((b) => [b.id, b.model, b.mcpServers, b.internalTools])).toEqual([
      ['pauteiro', 'auto', ['notes'], ['delegate']],
      ['coletor', 'auto', ['notes'], []],
      ['redator', 'auto', [], []],
    ]);
  });

  test.each([
    ['a placeholder for a bot that is not in the team', (t: TeamFile) => (t.bots[0]!.instructions += ' {ghost}')],
    ['two bots with the same id', (t: TeamFile) => (t.bots[1]!.id = 'pauteiro')],
    ['an unknown field', (t: TeamFile) => Object.assign(t.bots[0]!, { secret: 1 })],
    ['no bots', (t: TeamFile) => (t.bots.length = 0)],
    ['two bots that name each other', (t: TeamFile) => (t.bots[1]!.instructions += ' {pauteiro}')],
  ])('%s is refused', async (_name, spoil) => {
    const team = JSON.parse(await readFile(TEAM, 'utf8')) as TeamFile;
    spoil(team);
    const file = join(dir, 'team.json');
    await writeFile(file, JSON.stringify(team));
    await expect(loadExampleTeam(file)).rejects.toThrow();
  });
});

describe('installing the team', () => {
  test('creates the three bots, and the coordinator is told the ids the others really got', async () => {
    const result = await install(await loadExampleTeam(TEAM));
    expect(result.created.map((b) => b.id)).toEqual(['pauteiro', 'coletor', 'redator']);
    expect(result).toMatchObject({ existing: [], notCreated: [] });
    const coordinator = registry.get('pauteiro')!;
    expect(coordinator.instructions).toContain('bot `coletor`');
    expect(coordinator.instructions).toContain('bot `redator`');
    for (const bot of registry.list()) expect(bot.instructions).not.toMatch(/[{}]/);
    expect(coordinator).toMatchObject({ model: 'auto', mcpServers: ['notes'], internalTools: ['delegate'], sensitiveTools: [] });
  });

  test('a variant gets its own names and ids and a fixed model, and nothing else changes', async () => {
    const team = await loadExampleTeam(TEAM);
    await install(team);
    const result = await install(team, { suffix: 'fixo', model: 'claude/fable' });
    expect(result.created.map((b) => [b.id, b.name, b.model]).sort()).toEqual([
      ['coletor-fixo', 'Coletor fixo', 'claude/fable'],
      ['pauteiro-fixo', 'Pauteiro fixo', 'claude/fable'],
      ['redator-fixo', 'Redator fixo', 'claude/fable'],
    ]);
    const fixed = registry.get('pauteiro-fixo')!;
    expect(fixed.instructions).toContain('bot `coletor-fixo`');
    expect(fixed.instructions).toContain('bot `redator-fixo`');
    expect(fixed.instructions.replaceAll('-fixo', '')).toBe(registry.get('pauteiro')!.instructions);
    expect(result.ids).toEqual({ pauteiro: 'pauteiro-fixo', coletor: 'coletor-fixo', redator: 'redator-fixo' });
  });

  test('a second install creates nothing and says the three were already there', async () => {
    const team = await loadExampleTeam(TEAM);
    await install(team);
    const again = await install(team);
    expect(again).toMatchObject({ created: [], existing: ['Pauteiro', 'Coletor', 'Redator'], notCreated: [] });
    expect(registry.list()).toHaveLength(3);
  });

  test('a bot that already has one of the names is used as it is, under whatever id it has', async () => {
    await registry.create({ name: 'Scratch', instructions: '', model: 'fake/fast', mcpServers: [] });
    await registry.update('scratch', { name: 'Coletor', instructions: 'mine', model: 'fake/fast', mcpServers: [] });
    const result = await install(await loadExampleTeam(TEAM));
    expect(result.existing).toEqual(['Coletor']);
    expect(registry.get('scratch')!.instructions).toBe('mine');
    expect(registry.get('pauteiro')!.instructions).toContain('bot `scratch`');
  });

  test('a helper deleted and the team installed again: the coordinator that still names the old id is pointed out', async () => {
    const team = await loadExampleTeam(TEAM);
    expect((await install(team)).stale).toEqual([]);
    await registry.remove('coletor');
    const again = await install(team);
    expect(again.created.map((b) => b.name)).toEqual(['Coletor']);
    expect(again.created[0]!.id).not.toBe('coletor');
    expect(again.existing).toEqual(['Pauteiro', 'Redator']);
    expect(again.stale).toEqual(['Pauteiro']);
  });

  test('when the bot limit is reached midway, it stops and says what was left out', async () => {
    for (let i = 0; i < MAX_BOTS - 2; i += 1) await registry.create({ name: `Filler ${i}`, instructions: '', model: 'fake/fast', mcpServers: [] });
    const result = await install(await loadExampleTeam(TEAM));
    expect(result.created.map((b) => b.name)).toEqual(['Coletor', 'Redator']);
    expect(result.notCreated).toEqual(['Pauteiro']);
  });

  test('any other failure is not swallowed', async () => {
    const team = await loadExampleTeam(TEAM);
    await expect(
      installTeam(team, { suffix: '', model: null }, { existing: () => [], create: async () => Promise.reject(new Error('disk on fire')) }),
    ).rejects.toThrow('disk on fire');
    expect(BotLimitError).toBeDefined();
  });
});

describe('the sample notes and the rubric', () => {
  test('there is a note for each weekday', async () => {
    expect((await readdir(NOTES)).sort()).toEqual(['quarta.md', 'quinta.md', 'segunda.md', 'sexta.md', 'terca.md']);
  });

  test('every fact the rubric looks for is in the notes, in the words it looks for', async () => {
    const rubric = JSON.parse(await readFile(join(process.cwd(), 'config/example-team-rubric.json'), 'utf8')) as {
      facts: { id: string; groups: string[][] }[];
      days: string[];
      allowedNames: string[];
    };
    const notes = plain((await Promise.all((await readdir(NOTES)).map((f) => readFile(join(NOTES, f), 'utf8')))).join('\n'));
    expect(rubric.facts.length).toBeGreaterThanOrEqual(8);
    for (const fact of rubric.facts) {
      for (const group of fact.groups) expect(group.some((words) => notes.includes(plain(words))), `${fact.id}: ${group[0]}`).toBe(true);
    }
    for (const day of rubric.days) expect(notes).toContain(day);
    for (const name of rubric.allowedNames) expect(notes).toContain(plain(name));
  });
});

export type { BotConfig };
