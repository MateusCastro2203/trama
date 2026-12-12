import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { parseModelTable, type ModelTable } from '../../src/router/models.ts';
import { RateLimits, chooseModel } from '../../src/router/router.ts';

const flat = (score: number) => ({ conversation: score, extraction: score, synthesis: score, code: score, reasoning: score });
const table: ModelTable = {
  minScore: { low: 50, medium: 70, high: 85 },
  models: [
    { model: 'claude/small', costWeight: 1, source: 't', scores: flat(60) },
    { model: 'claude/mid', costWeight: 5, source: 't', scores: flat(80) },
    { model: 'claude/big', costWeight: 20, source: 't', scores: flat(90) },
    { model: 'other/mid', costWeight: 5, source: 't', scores: flat(82) },
  ],
};
const available = { claude: ['small', 'mid', 'big'], other: ['mid'] };
const choose = (change: Partial<Parameters<typeof chooseModel>[0]> = {}) =>
  chooseModel({
    table,
    classification: { taskType: 'code', difficulty: 'low' },
    available,
    allowedEngines: [],
    rateLimited: new Set(),
    ...change,
  });
const status = (result: ReturnType<typeof chooseModel>, model: string) => result.candidates.find((c) => c.model === model)!.status;

describe('choosing a model', () => {
  test('the cheapest of those that reach the minimum for the difficulty', () => {
    expect(choose()).toMatchObject({ chosen: 'claude/small', reason: 'cheapest_eligible' });
    expect(choose({ classification: { taskType: 'code', difficulty: 'high' } })).toMatchObject({ chosen: 'claude/big', reason: 'cheapest_eligible' });
  });

  test('equal cost goes to the higher score', () => {
    expect(choose({ classification: { taskType: 'code', difficulty: 'medium' } }).chosen).toBe('other/mid');
  });

  test('when no one reaches the minimum, the best there is', () => {
    const result = choose({ classification: { taskType: 'code', difficulty: 'high' }, available: { claude: ['small', 'mid'] } });
    expect(result).toMatchObject({ chosen: 'claude/mid', reason: 'best_available' });
    expect(status(result, 'claude/mid')).toBe('below_minimum');
  });

  test('every candidate is listed with its score, cost and why it was or was not eligible', () => {
    const result = choose({
      classification: { taskType: 'code', difficulty: 'medium' },
      allowedEngines: ['claude'],
      available: { claude: ['small', 'mid'], other: ['mid'] },
      rateLimited: new Set(['claude/mid']),
    });
    expect(result.candidates).toEqual([
      { model: 'claude/small', score: 60, costWeight: 1, status: 'below_minimum' },
      { model: 'claude/mid', score: 80, costWeight: 5, status: 'rate_limited' },
      { model: 'claude/big', score: 90, costWeight: 20, status: 'unavailable' },
      { model: 'other/mid', score: 82, costWeight: 5, status: 'not_allowed' },
    ]);
    expect(result).toMatchObject({ chosen: 'claude/small', reason: 'best_available' });
  });

  test('the score used is the one for the kind of task', () => {
    const uneven: ModelTable = {
      minScore: table.minScore,
      models: [
        { model: 'claude/small', costWeight: 1, source: 't', scores: { ...flat(40), conversation: 90 } },
        { model: 'claude/big', costWeight: 9, source: 't', scores: flat(90) },
      ],
    };
    expect(choose({ table: uneven, classification: { taskType: 'conversation', difficulty: 'high' } }).chosen).toBe('claude/small');
    expect(choose({ table: uneven, classification: { taskType: 'code', difficulty: 'high' } }).chosen).toBe('claude/big');
  });

  test.each([
    ['no engine is installed', { available: {} }],
    ['the allowed engines are not installed', { allowedEngines: ['missing'] }],
    ['every model is rate limited', { rateLimited: new Set(table.models.map((m) => m.model)) }],
  ])('%s: nothing is chosen', (_name, change) => {
    expect(choose(change)).toMatchObject({ chosen: null, reason: 'none' });
  });

  test('an engine name that is a property of every object is not an engine', () => {
    const odd: ModelTable = { minScore: table.minScore, models: [{ model: 'constructor/name', costWeight: 1, source: 't', scores: flat(99) }] };
    expect(choose({ table: odd }).chosen).toBeNull();
  });

  test('with the table shipped with the app, an easy task and a hard one go to different models, and the easy one is cheaper', async () => {
    const shipped = parseModelTable(await readFile(join(process.cwd(), 'config', 'models.yaml'), 'utf8'));
    const all = { claude: ['haiku', 'sonnet', 'opus', 'fable'] };
    const pick = (taskType: 'conversation' | 'reasoning', difficulty: 'low' | 'high') =>
      chooseModel({ table: shipped, classification: { taskType, difficulty }, available: all, allowedEngines: [], rateLimited: new Set() }).chosen!;
    const easy = pick('conversation', 'low');
    const hard = pick('reasoning', 'high');
    expect(easy).toBe('claude/haiku');
    expect(hard).not.toBe(easy);
    const cost = (model: string) => shipped.models.find((m) => m.model === model)!.costWeight;
    expect(cost(easy)).toBeLessThan(cost(hard));
  });
});

describe('rate limits', () => {
  test('a marked model is out for the cooldown and back after it', () => {
    let now = 1_000;
    const limits = new RateLimits({ cooldownMs: 500, now: () => now });
    expect([...limits.current()]).toEqual([]);
    limits.mark('claude/mid');
    expect([...limits.current()]).toEqual(['claude/mid']);
    now += 499;
    expect(limits.current().has('claude/mid')).toBe(true);
    now += 1;
    expect(limits.current().has('claude/mid')).toBe(false);
  });

  test('marking again restarts the cooldown', () => {
    let now = 0;
    const limits = new RateLimits({ cooldownMs: 100, now: () => now });
    limits.mark('a/b');
    now = 90;
    limits.mark('a/b');
    now = 150;
    expect(limits.current().has('a/b')).toBe(true);
  });

  test('the default cooldown is fifteen minutes', () => {
    let now = 0;
    const limits = new RateLimits({ now: () => now });
    limits.mark('a/b');
    now = 899_999;
    expect(limits.current().has('a/b')).toBe(true);
    now = 900_000;
    expect(limits.current().has('a/b')).toBe(false);
  });
});
