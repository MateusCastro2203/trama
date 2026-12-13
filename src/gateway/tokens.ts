// Turn tokens: how the gateway knows which bot is calling.
//
// Every turn gets a random token, handed only to the engine process of that
// turn. The engine presents it on each MCP request. The token is not a
// password for the app: it works only on the gateway route and only while the
// turn is running.

import { randomBytes } from 'node:crypto';

export type TurnGrant = {
  threadId: string;
  turnId: string;
  botId: string;
  /** The turn the person started. A child turn carries its root's id; a root carries its own. */
  rootTurnId: string;
  /** 0 for a root turn, 1 for a turn it delegated, and so on. */
  depth: number;
  /** Aborted when the turn is cancelled. */
  signal: AbortSignal;
  /**
   * Set by the gateway the first time this turn's engine asks it for anything.
   * A turn that ends without it never had its tools.
   */
  reached?: boolean;
  /**
   * Set when an approval request of this turn got no answer in time. Nobody is
   * there, so later sensitive calls of the turn are denied without waiting again.
   */
  unattended?: boolean;
  /** The schedule that started the request this turn belongs to, when one did. A child turn carries it too. */
  scheduleId?: string;
};

export class TurnTokens {
  private readonly grants = new Map<string, TurnGrant>();

  issue(grant: TurnGrant): string {
    const token = randomBytes(32).toString('base64url');
    this.grants.set(token, grant);
    return token;
  }

  resolve(token: string): TurnGrant | null {
    return this.grants.get(token) ?? null;
  }

  revoke(token: string): void {
    this.grants.delete(token);
  }
}
