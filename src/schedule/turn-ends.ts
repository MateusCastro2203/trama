// How a turn ended, read from the events every turn already writes.

import type { CanonicalEvent } from '../core/events.ts';
import type { TurnEnd } from './scheduler.ts';

/**
 * Calls `listener` once for each turn that ends. `expired`: the turn finished,
 * but a call of its own waited for a person and nobody answered in time.
 */
export function watchTurnEnds(subscribe: (listener: (event: CanonicalEvent) => void) => () => void, listener: (turnId: string, how: TurnEnd) => void): () => void {
  const unanswered = new Set<string>();
  return subscribe((event) => {
    if (event.turnId === null) return;
    if (event.type === 'tool.denied' && event.data.reason === 'timeout') unanswered.add(event.turnId);
    else if (event.type === 'turn.completed') listener(event.turnId, unanswered.delete(event.turnId) ? 'expired' : 'done');
    else if (event.type === 'turn.failed') {
      unanswered.delete(event.turnId);
      listener(event.turnId, event.data.code === 'cancelled' ? 'cancelled' : 'failed');
    }
  });
}
