import bankFacts from '../fistful/bankFacts';
import { debugLog, getTodayLocal } from '../../../../core/utils';
import type { SyncCallbacks, SyncHooks } from '../../../types';
import { parseAccountId, type IaApiClient } from '../../source/api';
import type { IaAccount } from '../../source/types';
import { applyBalanceSign } from '../../../../services/common/balanceUpload';
import { buildBalanceSeries, cashFlowsFromRows, type CashFlow } from './balanceHistory';
import { buildSettledRows, processRow, type IaSettledRow, type ProcessedIaTransaction } from './transactions';

const syncHooks: SyncHooks = {
  async fetchTransactions(api: unknown, accountId: string, fromDate: string, { onProgress }: SyncCallbacks) {
    onProgress('Downloading the transaction export...');
    const client = api as IaApiClient;
    const { no, type, subKey } = parseAccountId(accountId);
    const { rows, invalid: invalidRows } = await client.getTransactions(accountId, fromDate);
    const { settled, invalid: unclassified } = await buildSettledRows({ no, type }, subKey, rows);
    const invalid = [...invalidRows, ...unclassified];
    if (invalid.length > 0) {
      debugLog(
        `[iA] ${invalid.length} export row(s) were skipped:`,
        invalid.map((item) => item.reasons.join(' ')),
      );
    }
    // The contributions and withdrawals of the whole window (not just the new
    // ones) feed the balance reconstruction.
    return { settled, pending: [], metadata: { cashFlows: cashFlowsFromRows(settled) }, invalid };
  },

  processTransactions(settled: unknown[]) {
    return { settled: (settled as IaSettledRow[]).map((row) => processRow(row)), pending: [] };
  },

  getSettledRefId(tx: Record<string, unknown>) {
    return tx.referenceNumber as string;
  },

  getPendingRefId() {
    return '';
  },

  // Categories are assigned directly (Transfer / Buy / Sell / Financial Fees).
  async resolveCategories(transactions: unknown[]) {
    return transactions;
  },

  buildTransactionNotes(
    tx: Record<string, unknown>,
    { storeTransactionDetailsInNotes = false }: { storeTransactionDetailsInNotes?: boolean } = {},
  ) {
    const { notes, details } = tx as Pick<ProcessedIaTransaction, 'notes' | 'details'>;
    return [notes, storeTransactionDetailsInNotes ? details : ''].filter(Boolean).join('\n');
  },

  // Contributions and withdrawals on top of the last known balance (see
  // balanceHistory.ts). Always returns at least today's real balance: with no
  // history the orchestrator would otherwise upload nothing at all.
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
    const series = buildBalanceSeries({
      currentBalance,
      flows,
      baseline: previousBalance,
      fromDate,
      today,
    });
    return series.map(({ date, amount }) => ({
      date,
      // `|| 0` turns the -0 that negating zero produces into a plain 0.
      amount: (applyBalanceSign(amount, invertBalance) as number) || 0,
    }));
  },

  // The portal exposes no account-open date, so the first sync starts at the
  // oldest transaction of this account, found by exporting from the earliest
  // year the portal offers. No transactions (or no lookup) falls back to the
  // generic default.
  async suggestStartDate(api: unknown, accountId: string) {
    try {
      const client = api as IaApiClient;
      const earliestYearStart = await client.getEarliestAvailableDate(accountId);
      if (!earliestYearStart) return null;

      const { rows } = await client.getTransactions(accountId, earliestYearStart);
      const oldest = rows.map((row) => row.date).sort()[0];
      if (oldest) return { date: oldest, description: 'Date of the oldest transaction in this account' };
    } catch (error) {
      debugLog('[iA hooks] Could not determine the oldest transaction date:', (error as Error).message);
    }
    return null;
  },

  buildAccountEntry(account: Record<string, unknown>) {
    const ia = account as IaAccount;
    return {
      id: ia.accountId,
      accountId: ia.accountId,
      no: ia.no,
      type: ia.type,
      contractLabel: ia.contractLabel,
      subKey: ia.subKey,
      subLabel: ia.subLabel,
      nickname: ia.displayName,
      displayName: ia.displayName,
    };
  },
  bankFacts,
};

export default syncHooks;
