/**
 * What a load of an MBNA card gives
 */

import type { MbnaRawTransaction, MbnaStatementData } from './balanceReconstruction';

/** Current cycle transactions (pending + settled) */
export interface MbnaCycleTransactions {
  pending: MbnaRawTransaction[];
  settled: MbnaRawTransaction[];
}

/** What the balance reconstruction needs besides the transactions */
export interface MbnaMetadata extends Record<string, unknown> {
  statements: MbnaStatementData[];
  currentCycle: MbnaCycleTransactions;
}
