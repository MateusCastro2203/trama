// Measuring a request: what it cost and how much of the notes its answer covers.
// Pure: events and text in, numbers out. Nothing here calls a model.

import type { CanonicalEvent } from '../core/events.ts';
import type { ModelTable } from '../router/models.ts';

type Tokens = { inputTokens: number; outputTokens: number };

export type TurnRecord = {
  id: string;
  parentTurnId: string | null;
  /** `engine/model` that answered. Null when a bot in `auto` never got a route. */
  model: string | null;
  usage: Tokens | null;
  /** What classifying the turn cost, when a model did it. */
  classifier: ({ model: string } & Tokens) | null;
};

/** One record per turn, in the order the turns started. */
export function turnRecords(events: CanonicalEvent[]): TurnRecord[] {
  const records = new Map<string, TurnRecord>();
  for (const e of events) {
    if (e.turnId === null) continue;
    if (e.type === 'turn.started') {
      records.set(e.turnId, {
        id: e.turnId,
        parentTurnId: e.data.parentTurnId ?? null,
        model: e.data.engine === 'auto' ? null : `${e.data.engine}/${e.data.model}`,
        usage: null,
        classifier: null,
      });
      continue;
    }
    const record = records.get(e.turnId);
    if (!record) continue;
    if (e.type === 'turn.usage') record.usage = { ...e.data };
    if (e.type === 'route.decided') {
      // A turn redone on another model repeats the same classification: it replaces, it does not add.
      record.model = e.data.chosen;
      record.classifier = e.data.classifier ? { ...e.data.classifier } : null;
    }
  }
  return [...records.values()];
}

export type RequestCost = {
  turns: number;
  /** Sum of the cost weight of the model of each turn. */
  weightSum: number;
  /** Cost weight times thousands of tokens, in and out, classification included. */
  weightedTokens: number;
  byModel: { model: string; turns: number }[];
  /** Turns with no usage recorded, no model, or a model that is not in the table. */
  unmeasured: number;
};

/** The cost of the turn `rootTurnId` and of every turn under it. */
export function requestCost(turns: TurnRecord[], rootTurnId: string, table: ModelTable): RequestCost {
  const weightOf = (model: string | null) => table.models.find((entry) => entry.model === model)?.costWeight ?? null;
  const thousands = (tokens: Tokens) => (tokens.inputTokens + tokens.outputTokens) / 1000;

  const inside = new Set<string>();
  let frontier = turns.filter((turn) => turn.id === rootTurnId);
  while (frontier.length > 0) {
    for (const turn of frontier) inside.add(turn.id);
    frontier = turns.filter((turn) => turn.parentTurnId !== null && inside.has(turn.parentTurnId) && !inside.has(turn.id));
  }

  const cost: RequestCost = { turns: 0, weightSum: 0, weightedTokens: 0, byModel: [], unmeasured: 0 };
  for (const turn of turns) {
    if (!inside.has(turn.id)) continue;
    cost.turns += 1;
    const weight = weightOf(turn.model);
    if (weight !== null) cost.weightSum += weight;
    if (weight !== null && turn.usage) cost.weightedTokens += weight * thousands(turn.usage);
    else cost.unmeasured += 1;
    if (turn.classifier) cost.weightedTokens += (weightOf(turn.classifier.model) ?? 0) * thousands(turn.classifier);
    if (turn.model !== null) {
      const row = cost.byModel.find((r) => r.model === turn.model);
      if (row) row.turns += 1;
      else cost.byModel.push({ model: turn.model, turns: 1 });
    }
  }
  cost.byModel.sort((a, b) => b.turns - a.turns || a.model.localeCompare(b.model));
  return cost;
}

export type Rubric = {
  /** The message sent to the coordinator. */
  request: string;
  /** A fact is covered when every group has one of its wordings in the text. */
  facts: { id: string; groups: string[][] }[];
  days: string[];
  /** Proper names that are in the notes. Any other one is listed for a person to check. */
  allowedNames: string[];
};

export type RubricResult = {
  covered: { id: string; matched: string }[];
  missing: string[];
  daysCovered: string[];
  unknownNames: string[];
  /** 0 to 100: share of the facts covered, and nothing else. */
  score: number;
};

/** Lower case, no accents: "ÍNDICE" and "indice" are the same word. */
const plain = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const CALENDAR = [
  'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado', 'domingo', 'feira',
  'janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
];

/**
 * Checks a text against a rubric, by words alone. It measures whether the
 * words of each fact are somewhere in the text, and lists capitalized words
 * that may be invented names. It does not check who did what, and it does not
 * measure whether the text reads well.
 */
export function applyRubric(text: string, rubric: Rubric): RubricResult {
  const flat = plain(text);
  const covered: RubricResult['covered'] = [];
  const missing: string[] = [];
  for (const fact of rubric.facts) {
    const found = fact.groups.map((group) => group.map(plain).find((wording) => flat.includes(wording)));
    if (found.every((wording) => wording !== undefined)) covered.push({ id: fact.id, matched: found.join(' + ') });
    else missing.push(fact.id);
  }

  // A capitalized word in the middle of a sentence that is neither a name of the notes nor a word of the rubric.
  const known = new Set([
    ...CALENDAR,
    ...rubric.days.map(plain),
    ...rubric.allowedNames.map(plain),
    ...rubric.facts.flatMap((fact) => fact.groups.flat().flatMap((wording) => plain(wording).split(/\s+/))),
  ]);
  const unknownNames: string[] = [];
  let end = -1;
  for (const match of text.matchAll(/\p{L}+/gu)) {
    const word = match[0];
    const gap = end === -1 ? '\n' : text.slice(end, match.index);
    end = match.index + word.length;
    // After a full stop, a heading, a dash, a bracket or a table bar, a capital letter says nothing.
    if (/[.!?:;—–\n|("“…*]| - /.test(gap)) continue;
    if (!/^\p{Lu}\p{Ll}/u.test(word) || known.has(plain(word)) || unknownNames.includes(word)) continue;
    unknownNames.push(word);
  }

  const share = rubric.facts.length === 0 ? 0 : Math.round((covered.length / rubric.facts.length) * 100);
  return {
    covered,
    missing,
    daysCovered: rubric.days.filter((day) => flat.includes(plain(day))),
    unknownNames,
    // The names are not subtracted: the list catches headings and misses invented people too often to be a number.
    score: share,
  };
}
