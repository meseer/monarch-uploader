/**
 * Monarch sync hooks for Webull Canada.
 *
 * @module integrations/webull/sinks/monarch/syncHooks
 */

import { getTodayLocal } from '../../../../core/utils';
import { applyBalanceSign } from '../../../../services/common/balanceUpload';
import type { SyncHooks } from '../../../types';
import type { WebullSettledRow } from '../../source/activityRows';
import type { BalanceBaseline, WebullAccount, WebullPositionsSnapshot } from '../../source/types';
import { buildBalanceSeries, cashFlowsFromRows, type CashFlow } from './balanceHistory';
import { holdingsHooks, toWebullPositions } from './holdings';
import { processOrderRow, type ProcessedWebullTransaction } from './transactions';

const syncHooks: SyncHooks = {
  // The cash that moved in the whole window rebuilds the balance of each day
  prepareRows: async (rows) => ({
    ...rows,
    metadata: { ...rows.metadata, cashFlows: cashFlowsFromRows(rows.settled as WebullSettledRow[]) },
  }),

  processTransactions(settled: unknown[]) {
    return {
      settled: (settled as WebullSettledRow[]).map((row) => processOrderRow(row)),
      pending: [],
    };
  },

  getSettledRefId(tx: Record<string, unknown>) {
    return String(tx.referenceNumber || '');
  },

  getPendingRefId() {
    return '';
  },

  getSettledAmount(tx: Record<string, unknown>) {
    return Number((tx as unknown as WebullSettledRow).amount) || 0;
  },

  async resolveCategories(transactions: unknown[]) {
    return transactions;
  },

  buildTransactionNotes(
    tx: Record<string, unknown>,
    { storeTransactionDetailsInNotes = false }: { storeTransactionDetailsInNotes?: boolean } = {},
  ) {
    const { notes, details } = tx as Pick<ProcessedWebullTransaction, 'notes' | 'details'>;
    return [notes, storeTransactionDetailsInNotes ? details : ''].filter(Boolean).join('\n');
  },

  buildBalanceHistory({
    currentBalance,
    metadata,
    fromDate,
    invertBalance,
    previousBalance = null,
    today = getTodayLocal(),
  }) {
    if (currentBalance === null || currentBalance === undefined) return null;
    const flows = (metadata?.cashFlows as CashFlow[] | undefined) ?? [];
    const checkpoints = (metadata?.checkpoints as BalanceBaseline[] | undefined) ?? [];
    const series = buildBalanceSeries({
      currentBalance,
      flows,
      baseline: previousBalance,
      checkpoints,
      fromDate,
      today,
    });
    return series.map(({ date, amount }) => ({
      date,
      amount: (applyBalanceSign(amount, invertBalance) as number) || 0,
    }));
  },

  buildAccountEntry(account: Record<string, unknown>) {
    const wb = account as unknown as WebullAccount;
    return {
      id: wb.accountId,
      accountId: wb.accountId,
      customerType: wb.customerType,
      accountType: wb.accountType,
      currency: wb.currency,
      nickname: wb.displayName,
      displayName: wb.displayName,
    };
  },

  preparePositions: (snapshot) => toWebullPositions(snapshot as WebullPositionsSnapshot),
  holdingsHooks,
};

export default syncHooks;
