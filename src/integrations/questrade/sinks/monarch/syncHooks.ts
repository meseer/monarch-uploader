/**
 * Questrade sync hooks: the Questrade side of the generic sync orchestrator.
 *
 * @module integrations/questrade/sinks/monarch/syncHooks
 */

import { mapInParallel } from '../../../../core/parallel';
import { debugLog } from '../../../../core/utils';
import { getUploadedTransactionIds } from '../../../../services/common/deduplication';
import type { InvalidSourceTransaction, PrepareRowsContext, SyncHooks } from '../../../types';
import { QuestradeAuthError } from '../../source/errors';
import type { QuestradeActivity, QuestradeOrder } from '../../source/types';
import { holdingsHooks } from './holdings';
import { resolveQuestradeCategories } from './orderCategories';
import { getTransactionId } from './transactionRules';
import {
  processQuestradeTransaction,
  toActivityTransaction,
  toOrderTransactions,
  withoutOrderedTrades,
  withoutUploadedTrades,
  type ProcessedQuestradeTransaction,
  type QuestradeSourceTransaction,
} from './transactions';

/** Details of an activity row, or null when they could not be loaded. */
async function readDetailsOf(
  row: QuestradeActivity,
  readDetails: PrepareRowsContext['readDetails'],
): Promise<QuestradeActivity | null> {
  if (!row.transactionUrl) return null;
  try {
    return (await readDetails(row)) as QuestradeActivity;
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
  uploadedIds: Set<string>,
  rows: QuestradeActivity[],
  { onProgress, readDetails }: PrepareRowsContext,
) {
  const newRows = rows.filter((row) => !uploadedIds.has(getTransactionId(row)));
  const detailsByRow = new Map(
    await mapInParallel(newRows, async (row, index) => {
      onProgress(`Loading transaction details (${index + 1}/${newRows.length})...`);
      return [row, await readDetailsOf(row, readDetails)] as const;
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

const syncHooks: SyncHooks = {
  /** Executed orders, and the activity that is not the trade of one of them, oldest first. */
  async prepareRows({ settled: rows, metadata }, accountId, context) {
    const activity = rows as QuestradeActivity[];
    const uploadedIds = getUploadedTransactionIds('questrade', accountId);
    const orders = metadata.orders as QuestradeOrder[];
    const { settled, invalid } = await addDetails(uploadedIds, withoutOrderedTrades(activity, orders), context);

    // Both lists are newest first; the sort keeps the order within a day
    const newOrders = withoutUploadedTrades(orders, activity, uploadedIds);
    const oldestFirst = [...toOrderTransactions(newOrders), ...settled]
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

  holdingsHooks,
};

export default syncHooks;
