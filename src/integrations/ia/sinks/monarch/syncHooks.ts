import { debugLog, getTodayLocal } from '../../../../core/utils';
import type { SyncHooks } from '../../../types';
import { parseAccountId } from '../../source/subAccounts';
import type { IaAccount, IaTransactionRow } from '../../source/types';
import { applyBalanceSign } from '../../../../services/common/balanceUpload';
import { buildBalanceSeries, cashFlowsFromRows, type CashFlow } from './balanceHistory';
import { buildSettledRows, processRow, type IaSettledRow, type ProcessedIaTransaction } from './transactions';

const syncHooks: SyncHooks = {
  async prepareRows({ settled: rows, invalid: unread = [], ...rest }, accountId) {
    const { no, type, subKey } = parseAccountId(accountId);
    const { settled, invalid: unclassified } = await buildSettledRows({ no, type }, subKey, rows as IaTransactionRow[]);
    const invalid = [...unread, ...unclassified];
    if (invalid.length > 0) {
      debugLog(
        `[iA] ${invalid.length} export row(s) were skipped:`,
        invalid.map((item) => item.reasons.join(' ')),
      );
    }
    // The contributions and withdrawals of the whole window (not just the new
    // ones) feed the balance reconstruction.
    return { ...rest, settled, metadata: { cashFlows: cashFlowsFromRows(settled) }, invalid };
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
};

export default syncHooks;
