// Spending: what each bot used, summed from the events on disk.
import { describe, expect, test } from 'vitest';
import type { CanonicalEvent } from '../../src/core/events.ts';
import type { ModelTable } from '../../src/router/models.ts';
import { spendingOf } from '../../src/team/spending.ts';

const scores = { code: 50, writing: 50, analysis: 50, chat: 50 } as never;
const table: ModelTable = {
  minScore: { low: 0, medium: 0, high: 0 },
  models: [
    { model: 'claude/haiku', costWeight: 1, scores, source: 'x' },
    { model: 'claude/opus', costWeight: 5, scores, source: 'x' },
  ],
} as ModelTable;

let n = 0;
const ev = (type: string, botId: string, turnId: string, data: object, ts = '2026-12-10T12:00:00.000Z', threadId = 'dm-a') => ({ id: `e${(n += 1)}`, ts, threadId, turnId, botId, type, data }) as unknown as CanonicalEvent;
const turn = (botId: string, turnId: string, model: string, input: number, output: number, ts?: string) => {
  const [engine, name] = model.split('/');
  return [ev('turn.started', botId, turnId, { engine, model: name }, ts), ev('turn.usage', botId, turnId, { inputTokens: input, outputTokens: output }, ts)];
};

describe('spendingOf', () => {
  test('no events is all zeros', () => {
    expect(spendingOf([], table, null)).toEqual({ total: { turns: 0, inputTokens: 0, outputTokens: 0, weightedTokens: 0, unmeasured: 0 }, byBot: [], byModel: [] });
  });

  test('sums turns and tokens per bot, and weighs tokens by the model that answered', () => {
    const spending = spendingOf([...turn('ana', 't1', 'claude/haiku', 1000, 500), ...turn('ana', 't2', 'claude/opus', 2000, 0), ...turn('bia', 't3', 'claude/haiku', 100, 100)], table, null);
    expect(spending.byBot).toEqual([
      { botId: 'ana', turns: 2, inputTokens: 3000, outputTokens: 500, weightedTokens: 11.5, unmeasured: 0 },
      { botId: 'bia', turns: 1, inputTokens: 100, outputTokens: 100, weightedTokens: 0.2, unmeasured: 0 },
    ]);
    expect(spending.total).toEqual({ turns: 3, inputTokens: 3100, outputTokens: 600, weightedTokens: 11.7, unmeasured: 0 });
    expect(spending.byModel).toEqual([
      { model: 'claude/opus', turns: 1, inputTokens: 2000, outputTokens: 0, weightedTokens: 10, unmeasured: 0 },
      { model: 'claude/haiku', turns: 2, inputTokens: 1100, outputTokens: 600, weightedTokens: 1.7, unmeasured: 0 },
    ]);
  });

  test('a bot in auto counts under the model the router chose, and the classification is counted too', () => {
    const events = [
      ev('turn.started', 'ana', 't1', { engine: 'auto', model: 'auto' }),
      ev('route.decided', 'ana', 't1', { taskType: 'chat', difficulty: 'low', classifiedBy: 'model', classifier: { model: 'claude/haiku', inputTokens: 300, outputTokens: 200 }, candidates: [], chosen: 'claude/opus', reason: 'cheapest_fit' }),
      ev('turn.usage', 'ana', 't1', { inputTokens: 1000, outputTokens: 0 }),
    ];
    const spending = spendingOf(events, table, null);
    expect(spending.byBot).toEqual([{ botId: 'ana', turns: 1, inputTokens: 1300, outputTokens: 200, weightedTokens: 5.5, unmeasured: 0 }]);
    expect(spending.byModel).toEqual([
      { model: 'claude/opus', turns: 1, inputTokens: 1000, outputTokens: 0, weightedTokens: 5, unmeasured: 0 },
      { model: 'claude/haiku', turns: 0, inputTokens: 300, outputTokens: 200, weightedTokens: 0.5, unmeasured: 0 },
    ]);
  });

  test('a turn with no usage, or on a model that is not in the table, is counted and marked unmeasured', () => {
    const events = [ev('turn.started', 'ana', 't1', { engine: 'claude', model: 'haiku' }), ...turn('ana', 't2', 'other/model', 1000, 1000), ev('turn.started', 'ana', 't3', { engine: 'auto', model: 'auto' })];
    const spending = spendingOf(events, table, null);
    expect(spending.byBot).toEqual([{ botId: 'ana', turns: 3, inputTokens: 1000, outputTokens: 1000, weightedTokens: 0, unmeasured: 3 }]);
    expect(spending.byModel.map((row) => [row.model, row.turns, row.unmeasured])).toEqual([['other/model', 1, 1], ['claude/haiku', 1, 1]]);
  });

  test('only turns that started in the period count, each whole', () => {
    const since = new Date('2026-12-05T00:00:00.000Z');
    const events = [
      ...turn('ana', 't1', 'claude/haiku', 1000, 0, '2026-12-04T23:59:59.000Z'),
      ...turn('ana', 't2', 'claude/haiku', 2000, 0, '2026-12-05T00:00:00.000Z'),
      ev('turn.started', 'bia', 't3', { engine: 'claude', model: 'haiku' }, '2026-12-04T23:59:00.000Z'),
      ev('turn.usage', 'bia', 't3', { inputTokens: 9, outputTokens: 9 }, '2026-12-05T00:01:00.000Z'),
    ];
    expect(spendingOf(events, table, since).byBot).toEqual([{ botId: 'ana', turns: 1, inputTokens: 2000, outputTokens: 0, weightedTokens: 2, unmeasured: 0 }]);
    expect(spendingOf(events, table, null).total.turns).toBe(3);
  });

  test('the same turn id in two conversations is two turns', () => {
    const events = [...turn('ana', 't1', 'claude/haiku', 1000, 0), ...turn('ana', 't1', 'claude/haiku', 1000, 0).map((e) => ({ ...e, threadId: 'dm-b' }))];
    expect(spendingOf(events, table, null).total.turns).toBe(2);
  });

  test('a usage reported twice for one turn replaces, does not add', () => {
    const events = [...turn('ana', 't1', 'claude/haiku', 1000, 0), ev('turn.usage', 'ana', 't1', { inputTokens: 1500, outputTokens: 0 })];
    expect(spendingOf(events, table, null).total.inputTokens).toBe(1500);
  });

  test('a child turn counts for the bot that did the work', () => {
    const events = [...turn('ana', 't1', 'claude/haiku', 100, 0), ev('turn.started', 'bia', 't2', { engine: 'claude', model: 'opus', parentTurnId: 't1', task: 'x' }), ev('turn.usage', 'bia', 't2', { inputTokens: 1000, outputTokens: 0 })];
    expect(spendingOf(events, table, null).byBot.map((row) => [row.botId, row.weightedTokens])).toEqual([['bia', 5], ['ana', 0.1]]);
  });
});
