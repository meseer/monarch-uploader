/**
 * Questrade sync hooks: the Questrade side of the generic sync orchestrator.
 *
 * @module integrations/questrade/sinks/monarch/syncHooks
 */

import { debugLog, getTodayLocal } from '../../../../core/utils';
import { applyBalanceSign } from '../../../../services/common/balanceUpload';
import { getUploadedTransactionIds } from '../../../../services/common/deduplication';
import type { InvalidSourceTransaction, SyncCallbacks, SyncHooks } from '../../../types';
import { QuestradeAuthError, type QuestradeApi } from '../../source/api';
import type { QuestradeActivity, QuestradeEquityPoint } from '../../source/types';
import { holdingsHooks } from './holdings';
import { resolveQuestradeCategories } from './orderCategories';
import { getTransactionId } from './transactionRules';
import {
  processQuestradeTransaction, toActivityTransaction, toOrderTransactions, withoutOrderedTrades,
  type ProcessedQuestradeTransaction, type QuestradeSourceTransaction,
} from './transactions';

/** What balance history needs from the fetch */
interface QuestradeFetchMetadata extends Record<string, unknown> {
  equityHistory: QuestradeEquityPoint[];
}

/** Details of an activity row, or null when they could not be loaded. */
async function fetchDetails(client: QuestradeApi, row: QuestradeActivity): Promise<QuestradeActivity | null> {
  if (!row.transactionUrl) return null;
  try {
    return await client.getActivityDetails(row.transactionUrl);
  } catch (error) {
    if (error instanceof QuestradeAuthError) throw error;
    debugLog('[Questrade] Transaction details unavailable:', (error as Error).message);
    return null;
  }
}

/**
 * Add details to the rows not uploaded yet.
 *
 * Without details a row still has its amount, and only loses the settlement
 * date and commission from its notes. A currency conversion is different: its
 * CAD amount is in the details only, so it is held back for the next sync.
 */
async function addDetails(
  client: QuestradeApi,
  accountId: string,
  rows: QuestradeActivity[],
  { onProgress }: SyncCallbacks,
) {
  const uploadedIds = getUploadedTransactionIds('questrade', accountId);
  const newCount = rows.filter((row) => !uploadedIds.has(getTransactionId(row))).length;
  const settled: QuestradeSourceTransaction[] = [];
  const invalid: InvalidSourceTransaction[] = [];
  let loaded = 0;

  for (const row of rows) {
    const id = getTransactionId(row);
    if (uploadedIds.has(id)) {
      settled.push(toActivityTransaction(row));
      continue;
    }
    if (loaded % 5 === 0) onProgress(`Loading transaction details (${loaded + 1}/${newCount})...`);
    loaded += 1;
    const details = await fetchDetails(client, row);
    if (row.transactionType === 'FX conversion' && !details?.fx) {
      invalid.push({
        id, date: row.transactionDate, description: row.description, reasons: ['The CAD amount of the currency conversion could not be loaded.'],
      });
      continue;
    }
    settled.push(toActivityTransaction(row, details ?? row));
  }
  return { settled, invalid };
}

const syncHooks: SyncHooks = {
  /**
   * Executed orders and activity since `fromDate`, oldest first, plus the
   * daily equity for balance history.
   *
   * Anything missing here fails the account's sync, so `lastSyncDate` stays
   * put and the next sync covers the same days again. That is also why the
   * balance is read here already: the orchestrator only skips the balance step
   * when it cannot read one, which would leave a gap in the history.
   */
  async fetchTransactions(api: unknown, accountId: string, fromDate: string, callbacks: SyncCallbacks) {
    const client = api as QuestradeApi;
    callbacks.onProgress('Fetching balance history...');
    await client.getBalance(accountId);
    const equityHistory = await client.getEquityHistory(accountId, fromDate, getTodayLocal());

    callbacks.onProgress('Fetching orders and transactions...');
    const orders = await client.getOrders(accountId, fromDate);
    const activity = withoutOrderedTrades(await client.getActivity(accountId, fromDate), orders);
    const { settled, invalid } = await addDetails(client, accountId, activity, callbacks);

    // Both sources are newest first; the sort keeps the order within a day
    const oldestFirst = [...toOrderTransactions(orders), ...settled]
      .reverse()
      .sort((a, b) => a.date.localeCompare(b.date));
    const metadata: QuestradeFetchMetadata = { equityHistory };
    return { settled: oldestFirst, pending: [], metadata, invalid };
  },

  processTransactions(settled: unknown[]) {
    return { settled: (settled as QuestradeSourceTransaction[]).map(processQuestradeTransaction), pending: [] };
  },

  // Raw and processed transactions both carry it
  getSettledRefId: (tx) => String(tx.referenceNumber || ''),

  // Questrade has no pending transactions
  getPendingRefId: () => '',

  resolveCategories: (transactions, accountId) => (
    resolveQuestradeCategories(transactions as ProcessedQuestradeTransaction[], accountId)
  ),

  buildTransactionNotes: (tx) => String(tx.notes || ''),

  /** Daily equity up to yesterday, then today's balance. */
  buildBalanceHistory({
    currentBalance, metadata, invertBalance, today = getTodayLocal(),
  }) {
    if (currentBalance === null || currentBalance === undefined) return null;
    const { equityHistory } = metadata as QuestradeFetchMetadata;
    const series = equityHistory
      .filter((point) => point.date && point.date < today && Number.isFinite(point.totalEquity))
      .map((point) => ({ date: point.date as string, amount: point.totalEquity as number }));
    return [...series, { date: today, amount: currentBalance }].map(({ date, amount }) => ({
      date, amount: applyBalanceSign(amount, invertBalance) as number,
    }));
  },

  /** First-sync start date: the day the account was opened. */
  async suggestStartDate(api: unknown, accountId: string) {
    try {
      const accounts = await (api as QuestradeApi).getAccounts();
      const createdOn = accounts.find((account) => account.accountId === accountId)?.createdOn?.slice(0, 10);
      return createdOn ? { date: createdOn, description: 'Account opening date' } : null;
    } catch (error) {
      debugLog('[Questrade] Could not read the account opening date:', (error as Error).message);
      return null;
    }
  },

  /** The fields stored under `questradeAccount` in the accounts list. */
  buildAccountEntry(account) {
    return {
      id: account.accountId,
      key: account.accountId,
      nickname: account.displayName,
      name: account.name,
      number: account.number,
      accountType: account.accountType,
      accountDetailType: account.accountDetailType,
      productType: account.productType,
      createdOn: account.createdOn,
    };
  },

  fetchPositions: (api, accountId) => (api as unknown as QuestradeApi).getPositions(accountId),
  holdingsHooks,
};

export default syncHooks;
