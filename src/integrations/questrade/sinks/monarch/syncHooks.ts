/**
 * Questrade sync hooks: the Questrade side of the generic sync orchestrator.
 *
 * @module integrations/questrade/sinks/monarch/syncHooks
 */

import bankFacts from '../fistful/bankFacts';
import { mapInParallel } from '../../../../core/parallel';
import { SourceNoDataError } from '../../../../core/sourceErrors';
import { debugLog, getTodayLocal } from '../../../../core/utils';
import { getUploadedTransactionIds } from '../../../../services/common/deduplication';
import type { InvalidSourceTransaction, SyncCallbacks, SyncHooks } from '../../../types';
import { QuestradeAuthError, type QuestradeApi } from '../../source/api';
import type { QuestradeActivity } from '../../source/types';
import { holdingsHooks } from './holdings';
import { resolveQuestradeCategories } from './orderCategories';
import { getTransactionId } from './transactionRules';
import {
  processQuestradeTransaction,
  toActivityTransaction,
  toOrderTransactions,
  withoutOrderedTrades,
  type ProcessedQuestradeTransaction,
  type QuestradeSourceTransaction,
} from './transactions';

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
  const newRows = rows.filter((row) => !uploadedIds.has(getTransactionId(row)));
  const detailsByRow = new Map(
    await mapInParallel(newRows, async (row, index) => {
      onProgress(`Loading transaction details (${index + 1}/${newRows.length})...`);
      return [row, await fetchDetails(client, row)] as const;
    }),
  );
  const settled: QuestradeSourceTransaction[] = [];
  const invalid: InvalidSourceTransaction[] = [];

  for (const row of rows) {
    const details = detailsByRow.get(row);
    if (detailsByRow.has(row) && row.transactionType === 'FX conversion' && !details?.fx) {
      invalid.push({
        id: getTransactionId(row),
        date: row.transactionDate,
        description: row.description,
        reasons: ['The CAD amount of the currency conversion could not be loaded.'],
      });
      continue;
    }
    settled.push(detailsByRow.has(row) ? toActivityTransaction(row, details ?? row) : toActivityTransaction(row));
  }
  return { settled, invalid };
}

/** Load a part of the account; null when Questrade has nothing for a closed account on its final sync. */
async function loadUnlessClosed<T>(load: () => Promise<T>, finalSync: boolean | undefined): Promise<T | null> {
  try {
    return await load();
  } catch (error) {
    if (finalSync && error instanceof SourceNoDataError) return null;
    throw error;
  }
}

const syncHooks: SyncHooks = {
  /**
   * Executed orders and activity since `fromDate`, oldest first.
   *
   * It needs both: activity lists the trades of executed orders again, so
   * without the orders they could not be told apart. If either fails, no
   * transaction is uploaded and the next sync covers the same days again.
   */
  async fetchTransactions(api: unknown, accountId: string, fromDate: string, callbacks: SyncCallbacks) {
    const client = api as QuestradeApi;
    callbacks.onProgress('Fetching orders and transactions...');
    const [orders, activityRows] = await Promise.all([
      loadUnlessClosed(() => client.getOrders(accountId, fromDate), callbacks.finalSync),
      loadUnlessClosed(() => client.getActivity(accountId, fromDate), callbacks.finalSync),
    ]);
    const rows = activityRows ?? [];
    if (!orders) {
      if (rows.length === 0) throw new SourceNoDataError('Questrade has no transactions for the account');
      throw new Error('Questrade returned transactions without orders, so trades could be uploaded twice');
    }
    const activity = withoutOrderedTrades(rows, orders);
    const { settled, invalid } = await addDetails(client, accountId, activity, callbacks);

    // Both sources are newest first; the sort keeps the order within a day
    const oldestFirst = [...toOrderTransactions(orders), ...settled]
      .reverse()
      .sort((a, b) => a.date.localeCompare(b.date));
    return { settled: oldestFirst, pending: [], metadata: {}, invalid };
  },

  processTransactions(settled: unknown[]) {
    return { settled: (settled as QuestradeSourceTransaction[]).map(processQuestradeTransaction), pending: [] };
  },

  // Raw and processed transactions both carry it
  getSettledRefId: (tx) => String(tx.referenceNumber || ''),

  // Questrade has no pending transactions
  getPendingRefId: () => '',

  resolveCategories: (transactions, accountId) =>
    resolveQuestradeCategories(transactions as ProcessedQuestradeTransaction[], accountId),

  buildTransactionNotes: (tx) => String(tx.notes || ''),

  /** Daily equity up to yesterday, then today's balance, which the history lacks. */
  async fetchBalanceHistory(api: unknown, accountId: string, fromDate: string, { finalSync }: SyncCallbacks) {
    const client = api as QuestradeApi;
    const today = getTodayLocal();
    const [balance, equityHistory] = await Promise.all([
      loadUnlessClosed(() => client.getBalance(accountId), finalSync),
      loadUnlessClosed(() => client.getEquityHistory(accountId, fromDate, today), finalSync),
    ]);
    const series = (equityHistory ?? [])
      .filter((point) => point.date && point.date < today && Number.isFinite(point.totalEquity))
      .map((point) => ({ date: point.date as string, amount: point.totalEquity as number }));
    if (balance) series.push({ date: today, amount: balance.currentBalance });
    if (series.length === 0) throw new SourceNoDataError('Questrade has no balance for the account');
    return series;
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
  bankFacts,
};

export default syncHooks;
