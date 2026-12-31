/**
 * Sinks
 *
 * A sink is where a sync sends accounts to. It says how far back it needs an
 * account, and gets it. It does not know where the data came from (ADR-021).
 *
 * Monarch is not one of these yet: it takes each institution's own rows,
 * because the ids of its transactions are made from them.
 */

import type { Day } from '../integrations/accountSource';
import type { AccountFacts, BankAccount } from '../services/fistfulUploads/bankFacts';

/** One sync of one account to a sink */
export interface SinkSync {
  /** The first day that the sink needs. Without it, everything there is. */
  from?: Day;
  /** @returns What to show when it is done */
  send(facts: AccountFacts): Promise<string>;
}

export interface AccountSink {
  /** Its row in the progress dialog */
  step: { key: string; name: string };
  /**
   * Start the sync of an account.
   * @param monarchId - Where Monarch has the account
   * @returns null when the user turned the sink off
   */
  open(account: BankAccount, monarchId?: string): Promise<SinkSync | null>;
  /** What the user can read about a failure */
  describeProblem(error: Error): string;
}
