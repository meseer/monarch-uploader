import { getTodayLocal } from '../../../../core/utils';
import { applyBalanceSign } from '../../../../services/common/balanceUpload';
import type { SyncHooks } from '../../../types';
import type { TdActivityRow } from '../../source/activityRows';
import type { TdPendingOrder } from '../../source/openOrders';
import type { TdAccount, TdPositionsSnapshot, TrendMetadata } from '../../source/types';
import { processActivityRow, type ProcessedTdActivity } from './activity';
import { buildTrendSeries } from './balanceHistory';
import { holdingsHooks, toTdPositions } from './holdings';
import { pendingIdFields, processPendingOrder } from './pendingOrders';

const syncHooks: SyncHooks = {
  processTransactions(settled: unknown[], pending: unknown[], { includePending }: { includePending: boolean }) {
    return {
      settled: (settled as TdActivityRow[]).map((row) => processActivityRow(row)),
      pending: includePending ? (pending as TdPendingOrder[]).map((order) => processPendingOrder(order)) : [],
    };
  },

  // Called with processed and raw rows: both carry `referenceNumber`.
  getSettledRefId(tx: Record<string, unknown>) {
    return String(tx.referenceNumber || '');
  },

  getPendingRefId(tx: Record<string, unknown>) {
    return String(tx.pendingId || '');
  },

  getPendingIdFields(tx: Record<string, unknown>) {
    return pendingIdFields(tx);
  },

  getSettledAmount(tx: Record<string, unknown>) {
    return Number((tx as unknown as TdActivityRow).amount) || 0;
  },

  // Categories are assigned directly from the action code.
  async resolveCategories(transactions: unknown[]) {
    return transactions;
  },

  buildTransactionNotes(
    tx: Record<string, unknown>,
    { storeTransactionDetailsInNotes = false }: { storeTransactionDetailsInNotes?: boolean } = {},
  ) {
    // Pending rows carry their order summary plus the pending ID so reconciliation finds them.
    if (tx.isPending) {
      return [tx.notes ? String(tx.notes) : '', tx.pendingId ? String(tx.pendingId) : ''].filter(Boolean).join('\n');
    }
    const { notes, details } = tx as Pick<ProcessedTdActivity, 'notes' | 'details'>;
    return [notes, storeTransactionDetailsInNotes ? details : ''].filter(Boolean).join('\n');
  },

  buildSettledNotes(settledTx: Record<string, unknown>, existingNotes: string) {
    const settledNotes = processActivityRow(settledTx as unknown as TdActivityRow).notes;
    const userLines = existingNotes
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !/^(BUY|SELL)\s+\d/.test(line));
    return [settledNotes, ...userLines].filter(Boolean).join('\n');
  },

  // The performance chart's points since the window start (only new ones on
  // later syncs), converted to CAD at today's rate, then today's balance.
  buildBalanceHistory({
    currentBalance,
    metadata,
    fromDate,
    invertBalance,
    previousBalance = null,
    today = getTodayLocal(),
  }) {
    if (currentBalance === null || currentBalance === undefined) return null;
    const { trendPoints = [], trendRate = 1 } = (metadata ?? {}) as Partial<TrendMetadata>;
    const series = buildTrendSeries({
      points: trendPoints,
      rate: trendRate,
      currentBalance,
      fromDate,
      after: previousBalance?.date ?? null,
      today,
    });
    return series.map(({ date, amount }) => ({
      date,
      amount: (applyBalanceSign(amount, invertBalance) as number) || 0,
    }));
  },

  buildAccountEntry(account: Record<string, unknown>) {
    const td = account as unknown as TdAccount;
    // The opaque API id is deliberately not stored.
    return {
      id: td.accountId,
      accountId: td.accountId,
      groupNumber: td.groupNumber,
      currency: td.currency,
      typeCode: td.typeCode,
      nickname: td.displayName,
      displayName: td.displayName,
    };
  },

  preparePositions: (snapshot) => toTdPositions(snapshot as TdPositionsSnapshot),
  holdingsHooks,
};

export default syncHooks;
