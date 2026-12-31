/**
 * Rogers Bank Sync Hooks
 *
 * The Rogers Bank side of the generic sync orchestrator.
 *
 * @module integrations/rogersbank/sinks/monarch/syncHooks
 */

import { getTodayLocal } from '../../../../core/utils';
import { getPendingIdFields, type RogersRawTransaction } from '../../source/transactions';
import { reconstructBalanceHistory } from '../../source/balanceReconstruction';
import { extractRogersCardholder } from '../../source/cardholderExtractor';
import {
  processRogersTransactions,
  getSettledDedupKey,
  getSettledAmount,
  buildTransactionNotes,
  buildSettledNotes,
  type ProcessedRogersTransaction,
} from './transactions';
import { resolveRogersCategories } from './categories';
import type { SyncHooks } from '../../../types';

/** Metadata the source passes on to balance reconstruction */
interface RogersFetchMetadata extends Record<string, unknown> {
  settled: RogersRawTransaction[];
}

/**
 * Daily balance history for the first sync, rebuilt from settled activities.
 * Later syncs get today's balance as a one-day history.
 *
 * Rogers reports the amount owed as positive, so it is negated for Monarch
 * unless the account's `invertBalance` setting is on.
 */
function buildBalanceHistory({
  currentBalance,
  metadata,
  fromDate,
  invertBalance,
  firstSync,
  today,
}: Parameters<NonNullable<SyncHooks['buildBalanceHistory']>>[0]) {
  if (currentBalance === null || currentBalance === undefined) return null;
  const sign = (amount: number): number => (invertBalance ? amount : -amount);
  // Later syncs upload today's balance only
  if (!firstSync) return [{ date: today ?? getTodayLocal(), amount: sign(currentBalance) }];

  const { settled } = metadata as RogersFetchMetadata;
  const history = reconstructBalanceHistory({
    settled,
    fromDate,
    toDate: today ?? getTodayLocal(),
    currentBalance,
    today,
  });
  if (history.length === 0) return null;

  return history.map((entry) => ({ date: entry.date, amount: sign(entry.amount) }));
}

/** The fields stored under `rogersbankAccount` in the accounts list */
function buildAccountEntry(account: Record<string, unknown>): Record<string, unknown> {
  return {
    id: account.accountId,
    nickname: account.displayName,
  };
}

/** Rogers Bank sync hooks */
const rogersbankSyncHooks: SyncHooks = {
  processTransactions: processRogersTransactions as unknown as SyncHooks['processTransactions'],
  getSettledRefId: getSettledDedupKey,
  getPendingRefId: (tx) => (tx.pendingId as string) || '',
  resolveCategories: ((transactions: ProcessedRogersTransaction[], accountId: string) =>
    resolveRogersCategories(transactions, accountId)) as unknown as SyncHooks['resolveCategories'],
  buildTransactionNotes,

  getPendingIdFields: getPendingIdFields as SyncHooks['getPendingIdFields'],
  getSettledAmount: getSettledAmount as SyncHooks['getSettledAmount'],
  buildSettledNotes,
  extractCardholder: extractRogersCardholder,
  buildBalanceHistory,
  buildAccountEntry,
};

export default rogersbankSyncHooks;
