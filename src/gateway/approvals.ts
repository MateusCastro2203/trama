// Pending approvals: the calls that are waiting for a person.
//
// A sensitive tool call stops here. The gateway asks `wait`, which stays open
// until the window decides (`decide`), the time runs out or the turn is
// cancelled. Nothing here is written to disk: the gateway records the outcome
// as events. After a restart no call is waiting, and none of them ran.

export type ApprovalVerdict = 'approved' | 'denied' | 'timeout' | 'cancelled';
/** `unknown`: no such call in that thread, or it was already decided. */
export type DecideResult = 'ok' | 'unknown';

const DEFAULT_TIMEOUT_MS = 300_000;

type Pending = { threadId: string; settle: (verdict: ApprovalVerdict) => void };

export class Approvals {
  private readonly waiting = new Map<string, Pending>();
  private readonly timeoutMs: () => number;

  /** `timeoutMs` as a function is read when each call starts waiting: the person can change the limit. */
  constructor(options: { timeoutMs?: number | (() => number) } = {}) {
    const limit = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.timeoutMs = typeof limit === 'function' ? limit : () => limit;
  }

  /** Settles exactly once. Rejects only if this call is already waiting. */
  wait(key: { threadId: string; toolId: string }, signal: AbortSignal): Promise<ApprovalVerdict> {
    if (this.waiting.has(key.toolId)) return Promise.reject(new Error('this call is already waiting for approval'));
    if (signal.aborted) return Promise.resolve('cancelled');

    return new Promise((resolve) => {
      const onAbort = () => settle('cancelled');
      const timer = setTimeout(() => settle('timeout'), this.timeoutMs());
      const settle = (verdict: ApprovalVerdict) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        this.waiting.delete(key.toolId);
        resolve(verdict);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.waiting.set(key.toolId, { threadId: key.threadId, settle });
    });
  }

  decide(threadId: string, toolId: string, decision: 'approve' | 'deny'): DecideResult {
    if (decision !== 'approve' && decision !== 'deny') return 'unknown';
    const pending = this.waiting.get(toolId);
    if (!pending || pending.threadId !== threadId) return 'unknown';
    pending.settle(decision === 'approve' ? 'approved' : 'denied');
    return 'ok';
  }

  /** Ids of the calls of one thread that are waiting right now. */
  pending(threadId: string): string[] {
    return [...this.waiting].filter(([, pending]) => pending.threadId === threadId).map(([toolId]) => toolId);
  }
}
