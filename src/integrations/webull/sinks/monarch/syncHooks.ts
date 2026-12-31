/**
 * Monarch sync hooks for Webull Canada.
 *
 * @module integrations/webull/sinks/monarch/syncHooks
 */

import bankFacts from '../fistful/bankFacts';
import { debugLog, getTodayLocal } from '../../../../core/utils';
import { applyBalanceSign } from '../../../../services/common/balanceUpload';
import type { SyncCallbacks, SyncHooks } from '../../../types';
import type { WebullApiClient } from '../../source/api';
import type { BalanceBaseline, WebullAccount } from '../../source/types';
import { buildBalanceSeries, cashFlowsFromRows, type CashFlow } from './balanceHistory';
import { fetchWebullPositions, holdingsHooks } from './holdings';
import { processOrderRow, type ProcessedWebullTransaction } from './transactions';
import { buildFundingRows, buildOrderRows, type WebullSettledRow } from '../../source/activityRows';
import { deduplicateStatementTransfers, safeFetchStatementData } from '../../source/statements';

/** Safely fetch funding transfers; failures never abort a sync. */
async function safeGetFundingTransfers(client: WebullApiClient, accountId: string) {
  if (typeof client.getFundingTransfers !== 'function') return [];
  try {
    return await client.getFundingTransfers(accountId);
  } catch (error) {
    debugLog('[Webull] Funding transfers unavailable:', (error as Error).message);
    return [];
  }
}

const syncHooks: SyncHooks = {
  async fetchTransactions(api: unknown, accountId: string, fromDate: string, { onProgress }: SyncCallbacks) {
    const client = api as WebullApiClient;
    onProgress('Fetching Webull orders & funding...');
    const [rawOrders, rawTransfers] = await Promise.all([
      client.getOrders(accountId, fromDate),
      safeGetFundingTransfers(client, accountId),
    ]);
    const { rows: orderRows, invalid: orderInvalid } = buildOrderRows(rawOrders, fromDate);
    const fundingRows = buildFundingRows(rawTransfers, fromDate);

    const stmtData = await safeFetchStatementData(client, accountId, fromDate, onProgress);
    const stmtRows = deduplicateStatementTransfers(fundingRows, stmtData.rows);
    const invalid = [...orderInvalid, ...stmtData.invalid];

    if (invalid.length > 0) {
      debugLog(
        `[Webull] ${invalid.length} transaction(s) skipped:`,
        invalid.map((i) => i.reasons.join(' ')),
      );
    }

    const settled = [...orderRows, ...fundingRows, ...stmtRows].sort(
      (a, b) => a.date.localeCompare(b.date) || a.referenceNumber.localeCompare(b.referenceNumber),
    );
    return {
      settled,
      pending: [],
      metadata: {
        cashFlows: cashFlowsFromRows(settled),
        checkpoints: stmtData.checkpoints,
      },
      invalid,
    };
  },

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

  async suggestStartDate(api: unknown, accountId: string) {
    const client = api as WebullApiClient;
    try {
      const [rawOrders, rawTransfers, stmtMonths] = await Promise.all([
        client.getOrders(accountId),
        safeGetFundingTransfers(client, accountId),
        typeof client.getStatementDates === 'function'
          ? client.getStatementDates(accountId).catch(() => [])
          : Promise.resolve([]),
      ]);
      const orderDates = buildOrderRows(rawOrders).rows.map((r) => r.date);
      const fundingDates = buildFundingRows(rawTransfers).map((r) => r.date);
      const oldestActivity = [...orderDates, ...fundingDates].sort()[0] ?? null;
      const earliestMonth = stmtMonths.filter((m) => /^\d{4}-\d{2}$/.test(m)).sort()[0] ?? null;
      const earliestStmtDate = earliestMonth ? `${earliestMonth}-01` : null;

      if (earliestStmtDate && (!oldestActivity || earliestStmtDate < oldestActivity)) {
        return { date: earliestStmtDate, description: 'Earliest available monthly statement' };
      }
      if (oldestActivity) {
        return { date: oldestActivity, description: 'Date of the oldest transaction or funding activity' };
      }
    } catch (error) {
      debugLog('[Webull] Could not determine start date:', (error as Error).message);
    }
    return null;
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

  fetchPositions: fetchWebullPositions as SyncHooks['fetchPositions'],
  holdingsHooks,
  bankFacts,
};

export default syncHooks;
