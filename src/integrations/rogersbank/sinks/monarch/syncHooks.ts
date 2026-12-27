/**
 * Rogers Bank Sync Hooks
 *
 * The Rogers Bank side of the generic sync orchestrator.
 *
 * @module integrations/rogersbank/sinks/monarch/syncHooks
 */

import bankFacts from '../fistful/bankFacts';
import { debugLog, formatDate, getTodayLocal } from '../../../../core/utils';
import toast from '../../../../ui/toast';
import { separateActivities, type RogersRawTransaction } from '../../source/transactions';
import { reconstructBalanceHistory } from '../../source/balanceReconstruction';
import { extractRogersCardholder } from '../../source/cardholderExtractor';
import type { RogersBankApi } from '../../source/api';
import {
  processRogersTransactions,
  getSettledDedupKey,
  getPendingIdFields,
  getSettledAmount,
  buildTransactionNotes,
  buildSettledNotes,
  type ProcessedRogersTransaction,
} from './transactions';
import { resolveRogersCategories } from './categories';
import type { SyncHooks, SyncCallbacks } from '../../../types';

/** Metadata the fetch hook passes on to balance reconstruction */
interface RogersFetchMetadata extends Record<string, unknown> {
  settled: RogersRawTransaction[];
  truncated: boolean;
}

/** Last day of the current month: Rogers dates some activities ahead of today */
function getEndOfCurrentMonth(): string {
  const now = new Date();
  return formatDate(new Date(now.getFullYear(), now.getMonth() + 1, 0));
}

/**
 * Fetch the activities from `fromDate` and split them into settled and
 * pending, oldest first. Rogers returns at most 1000 activities: the feed is
 * then reported incomplete, so pending reconciliation deletes nothing.
 */
async function fetchTransactions(
  api: RogersBankApi,
  accountId: string,
  fromDate: string,
  { onProgress }: SyncCallbacks,
) {
  onProgress('Fetching transactions...');
  const result = await api.getTransactions(accountId, fromDate, getEndOfCurrentMonth());

  if (result.truncated) {
    debugLog('[rogersbank] Activity list truncated at the API limit; older activities may be missing');
    toast.show(
      'Rogers Bank returned its maximum of 1000 transactions, so older ones may be missing. Balance history for early dates may be approximate.',
      'warning',
    );
  }

  const { settled, pending } = separateActivities(result.transactions);
  const metadata: RogersFetchMetadata = { settled, truncated: result.truncated };
  return { settled, pending, metadata, sourceDataComplete: !result.truncated };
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

/** First-sync start date: the day the account was opened */
async function suggestStartDate(api: RogersBankApi, accountId: string) {
  try {
    const { openedDate } = await api.getAccountDetails(accountId);
    return openedDate ? { date: openedDate, description: 'Account open date' } : null;
  } catch (error) {
    debugLog('[rogersbank] Could not read the account open date:', (error as Error).message);
    return null;
  }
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
  fetchTransactions: fetchTransactions as unknown as SyncHooks['fetchTransactions'],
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
  suggestStartDate: suggestStartDate as unknown as SyncHooks['suggestStartDate'],
  buildAccountEntry,
  bankFacts,
};

export default rogersbankSyncHooks;
