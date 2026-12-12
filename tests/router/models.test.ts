import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { loadModelTable, parseModelTable } from '../../src/router/models.ts';

const DEFAULTS = join(process.cwd(), 'config', 'models.yaml');
const scores = 'scores: { conversation: 1, extraction: 2, synthesis: 3, code: 4, reasoning: 5 }';
const table = (models: string) => `minScore: { low: 10, medium: 20, high: 30 }\nmodels:\n${models}`;
const entry = (model: string, extra = '') => `  - model: ${model}\n    costWeight: 2\n    source: test\n    ${scores}\n${extra}`;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cookies-models-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('the model table file', () => {
  test('the first read creates the copy the user edits, from the defaults', async () => {
    const file = join(dir, 'models.yaml');
    const loaded = await loadModelTable(file, DEFAULTS);
    expect(await readFile(file, 'utf8')).toBe(await readFile(DEFAULTS, 'utf8'));
    expect(loaded.models.length).toBeGreaterThan(0);
  });

  test('an edit is seen by the next read', async () => {
    const file = join(dir, 'models.yaml');
    await loadModelTable(file, DEFAULTS);
    await writeFile(file, table(entry('fake/fast')));
    expect((await loadModelTable(file, DEFAULTS)).models.map((m) => m.model)).toEqual(['fake/fast']);
  });

  test.each([
    ['text that is not YAML', 'models: [unclosed'],
    ['YAML of another shape', 'hello: world'],
    ['an empty file', ''],
  ])('%s is set aside as .broken and the defaults apply', async (_name, content) => {
    const file = join(dir, 'models.yaml');
    await writeFile(file, content);
    const loaded = await loadModelTable(file, DEFAULTS);
    expect(loaded).toEqual(parseModelTable(await readFile(DEFAULTS, 'utf8')));
    expect((await readdir(dir)).some((name) => name.startsWith('models.yaml.broken'))).toBe(true);
    expect(await readFile(file, 'utf8')).toBe(await readFile(DEFAULTS, 'utf8'));
  });
});

describe('a broken table, read by several turns at once', () => {
  test('every reader gets the defaults; none fails', async () => {
    const file = join(dir, 'models.yaml');
    const defaults = parseModelTable(await readFile(DEFAULTS, 'utf8'));
    for (let round = 0; round < 10; round += 1) {
      await writeFile(file, 'models: [oops');
      const results = await Promise.allSettled([1, 2, 3, 4].map(() => loadModelTable(file, DEFAULTS)));
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled']);
      for (const r of results) expect(r.status === 'fulfilled' && r.value).toEqual(defaults);
    }
    expect(await readFile(`${file}.broken`, 'utf8')).toBe('models: [oops');
  });

  test('setting a table aside is said out loud, with the reason', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const file = join(dir, 'models.yaml');
    await writeFile(file, 'hello: world');
    await loadModelTable(file, DEFAULTS);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('models.yaml.broken');
    warn.mockRestore();
  });

  test('the defaults are put in place in one step: no reader ever sees a half-written file', async () => {
    const file = join(dir, 'models.yaml');
    await loadModelTable(file, DEFAULTS);
    expect((await readdir(dir)).sort()).toEqual(['models.yaml']);
  });
});

describe('what a model table may hold', () => {
  test('a valid table is read as written', () => {
    expect(parseModelTable(table(entry('claude/haiku')))).toEqual({
      minScore: { low: 10, medium: 20, high: 30 },
      models: [
        { model: 'claude/haiku', costWeight: 2, source: 'test', scores: { conversation: 1, extraction: 2, synthesis: 3, code: 4, reasoning: 5 } },
      ],
    });
  });

  test.each([
    ['an unknown field', table(entry('a/b', '    note: x\n'))],
    ['a score above 100', table(entry('a/b').replace('code: 4', 'code: 101'))],
    ['a negative score', table(entry('a/b').replace('code: 4', 'code: -1'))],
    ['a missing task type', table(entry('a/b').replace(', reasoning: 5', ''))],
    ['a cost of zero', table(entry('a/b').replace('costWeight: 2', 'costWeight: 0'))],
    ['a repeated model', table(entry('a/b') + entry('a/b'))],
    ['a model without an engine', table(entry('haiku'))],
    ['a model named auto', table(entry('auto'))],
    ['an empty source', table(entry('a/b').replace('source: test', 'source: ""'))],
    ['no models', table('  []')],
    ['more than 30 models', table(Array.from({ length: 31 }, (_, i) => entry(`a/m${i}`)).join(''))],
    ['a minimum out of range', table(entry('a/b')).replace('high: 30', 'high: 300')],
  ])('%s is refused', (_name, text) => {
    expect(() => parseModelTable(text)).toThrow();
  });

  test('the table shipped with the app is valid, covers the four claude models, and says where every score comes from', async () => {
    const shipped = parseModelTable(await readFile(DEFAULTS, 'utf8'));
    expect(shipped.models.map((m) => m.model)).toEqual(['claude/haiku', 'claude/sonnet', 'claude/opus', 'claude/fable']);
    for (const model of shipped.models) expect(model.source.length).toBeGreaterThan(20);
    expect(shipped.minScore.low).toBeLessThan(shipped.minScore.medium);
    expect(shipped.minScore.medium).toBeLessThan(shipped.minScore.high);
  });
});
