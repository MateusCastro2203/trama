// Spending: what each bot used, summed from the events on disk.
// Pure: events and the model table in, numbers out.
//
// The unit is not money. A subscription does not charge per token; what can be
// compared is tokens, and tokens weighed by the cost weight the model table
// gives each model.

import type { CanonicalEvent } from '../core/events.ts';
import type { ModelTable } from '../router/models.ts';

export type SpendingRow = {
  turns: number;
  /** As the engine reported them, the router's classification included. */
  inputTokens: number;
  outputTokens: number;
  /** Cost weight times thousands of tokens, in and out. */
  weightedTokens: number;
  /** Turns with no usage recorded, no model, or a model that is not in the table: their weight is not in the sum. */
  unmeasured: number;
};

export type Spending = {
  total: SpendingRow;
  /** Most weighed tokens first. */
  byBot: ({ botId: string } & SpendingRow)[];
  byModel: ({ model: string } & SpendingRow)[];
};

type Tokens = { inputTokens: number; outputTokens: number };
type Turn = { botId: string; model: string | null; usage: Tokens | null; classifier: ({ model: string } & Tokens) | null };

const empty = (): SpendingRow => ({ turns: 0, inputTokens: 0, outputTokens: 0, weightedTokens: 0, unmeasured: 0 });
const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Sums the turns that started at or after `since` (all of them when null).
 * A turn belongs to the bot that did the work, child turns included.
 */
export function spendingOf(events: CanonicalEvent[], table: ModelTable, since: Date | null): Spending {
  const turns = new Map<string, Turn>();
  for (const e of events) {
    if (e.turnId === null || e.botId === null) continue;
    // A turn id is unique inside its conversation only.
    const key = `${e.threadId}\n${e.turnId}`;
    if (e.type === 'turn.started') {
      if (since !== null && new Date(e.ts).getTime() < since.getTime()) continue;
      turns.set(key, { botId: e.botId, model: e.data.engine === 'auto' ? null : `${e.data.engine}/${e.data.model}`, usage: null, classifier: null });
      continue;
    }
    const turn = turns.get(key);
    if (!turn) continue;
    if (e.type === 'turn.usage') turn.usage = { ...e.data };
    if (e.type === 'route.decided') {
      // A turn redone on another model repeats the classification: replaces, does not add.
      turn.model = e.data.chosen;
      turn.classifier = e.data.classifier ? { ...e.data.classifier } : null;
    }
  }

  const weightOf = (model: string | null) => table.models.find((entry) => entry.model === model)?.costWeight ?? null;
  const total = empty();
  const bots = new Map<string, SpendingRow>();
  const models = new Map<string, SpendingRow>();
  const rowOf = (rows: Map<string, SpendingRow>, key: string) => rows.get(key) ?? rows.set(key, empty()).get(key)!;
  const add = (rows: SpendingRow[], tokens: Tokens, weight: number | null) => {
    for (const row of rows) {
      row.inputTokens += tokens.inputTokens;
      row.outputTokens += tokens.outputTokens;
      if (weight !== null) row.weightedTokens += (weight * (tokens.inputTokens + tokens.outputTokens)) / 1000;
    }
  };

  for (const turn of turns.values()) {
    const rows = [total, rowOf(bots, turn.botId), ...(turn.model === null ? [] : [rowOf(models, turn.model)])];
    const weight = weightOf(turn.model);
    for (const row of rows) {
      row.turns += 1;
      if (weight === null || turn.usage === null) row.unmeasured += 1;
    }
    if (turn.usage) add(rows, turn.usage, weight);
    if (turn.classifier) add([total, rowOf(bots, turn.botId), rowOf(models, turn.classifier.model)], turn.classifier, weightOf(turn.classifier.model));
  }

  const finish = <T extends SpendingRow>(row: T): T => ({ ...row, weightedTokens: round(row.weightedTokens) });
  const order = <T extends SpendingRow>(rows: T[], name: (row: T) => string) =>
    rows.sort((a, b) => b.weightedTokens - a.weightedTokens || b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens) || name(a).localeCompare(name(b)));
  return {
    total: finish(total),
    byBot: order([...bots].map(([botId, row]) => finish({ botId, ...row })), (row) => row.botId),
    byModel: order([...models].map(([model, row]) => finish({ model, ...row })), (row) => row.model),
  };
}
