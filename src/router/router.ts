import type { CandidateStatus } from '../core/events.ts';
import type { Classification } from './classify.ts';
import type { ModelTable } from './models.ts';

/** The models each engine offers right now, by engine id. An engine that is not installed or logged in is absent. */
export type Available = Record<string, readonly string[]>;

export type Candidate = { model: string; score: number; costWeight: number; status: CandidateStatus };

export type Choice = {
  candidates: Candidate[];
  /** `engine/model`, or null when no model in the table can be used at all. */
  chosen: string | null;
  reason: 'cheapest_eligible' | 'best_available' | 'none';
};

/**
 * Picks a model for a task. Pure.
 *
 * Among the models the bot may use that are there and not rate limited, the
 * cheapest whose score for this kind of task reaches the minimum for its
 * difficulty; equal cost goes to the higher score. When none reaches it, the
 * highest score there is.
 */
export function chooseModel(input: {
  table: ModelTable;
  classification: Classification;
  available: Available;
  allowedEngines: readonly string[];
  rateLimited: ReadonlySet<string>;
}): Choice {
  const { table, classification, available, allowedEngines, rateLimited } = input;
  const minimum = table.minScore[classification.difficulty];

  const candidates = table.models.map((entry): Candidate => {
    const separator = entry.model.indexOf('/');
    const engine = entry.model.slice(0, separator);
    const name = entry.model.slice(separator + 1);
    const score = entry.scores[classification.taskType];
    let status: CandidateStatus;
    if (allowedEngines.length > 0 && !allowedEngines.includes(engine)) status = 'not_allowed';
    else if (!Object.hasOwn(available, engine) || !available[engine]!.includes(name)) status = 'unavailable';
    else if (rateLimited.has(entry.model)) status = 'rate_limited';
    else status = score >= minimum ? 'eligible' : 'below_minimum';
    return { model: entry.model, score, costWeight: entry.costWeight, status };
  });

  const eligible = candidates.filter((c) => c.status === 'eligible');
  if (eligible.length > 0) {
    const best = eligible.reduce((a, b) => (b.costWeight < a.costWeight || (b.costWeight === a.costWeight && b.score > a.score) ? b : a));
    return { candidates, chosen: best.model, reason: 'cheapest_eligible' };
  }
  const usable = candidates.filter((c) => c.status === 'below_minimum');
  if (usable.length > 0) {
    const best = usable.reduce((a, b) => (b.score > a.score || (b.score === a.score && b.costWeight < a.costWeight) ? b : a));
    return { candidates, chosen: best.model, reason: 'best_available' };
  }
  return { candidates, chosen: null, reason: 'none' };
}

/** Remembers which models hit a rate limit, each for a while. In memory: a restart forgets, and the next error marks it again. */
export class RateLimits {
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly until = new Map<string, number>();

  constructor(options: { cooldownMs?: number; now?: () => number } = {}) {
    this.cooldownMs = options.cooldownMs ?? 900_000;
    this.now = options.now ?? Date.now;
  }

  mark(model: string): void {
    this.until.set(model, this.now() + this.cooldownMs);
  }

  current(): ReadonlySet<string> {
    const now = this.now();
    for (const [model, until] of this.until) if (until <= now) this.until.delete(model);
    return new Set(this.until.keys());
  }
}
