/**
 * Monarch sync hooks for Webull Canada.
 *
 * @module integrations/webull/sinks/monarch/syncHooks
 */

import { debugLog, getTodayLocal } from '../../../../core/utils';
import { applyBalanceSign } from '../../../../services/common/balanceUpload';
import type { InvalidSourceTransaction, SyncCallbacks, SyncHooks } from '../../../types';
import type { WebullApiClient } from '../../source/api';
import { extractPdfPages } from '../../source/pdfExtractor';
import { consolidateMonthlyCheckpoints, parseStatementPages } from '../../source/statementParser';
import type { WebullAccount, WebullParsedStatement } from '../../source/types';
import { buildBalanceSeries, cashFlowsFromRows, type BalanceBaseline, type CashFlow } from './balanceHistory';
import { fetchWebullPositions, holdingsHooks } from './holdings';
import {
  buildFundingRows,
  buildOrderRows,
  buildStatementActivityRows,
  processOrderRow,
  type ProcessedWebullTransaction,
  type WebullSettledRow,
} from './transactions';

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

interface StatementSyncData {
  rows: WebullSettledRow[];
  invalid: InvalidSourceTransaction[];
  checkpoints: BalanceBaseline[];
}

/**
 * Download and parse monthly PDF statements intersecting `[fromDate, today]`
 * to recover non-trade cash activities and real month-end CAD balance checkpoints.
 * Failures are logged and never abort the sync.
 */
async function safeFetchStatementData(
  client: WebullApiClient,
  accountId: string,
  fromDate: string,
  onProgress: (message: string) => void,
): Promise<StatementSyncData> {
  if (typeof client.listStatements !== 'function' || typeof client.downloadStatementPdf !== 'function') {
    return { rows: [], invalid: [], checkpoints: [] };
  }
  try {
    onProgress('Checking Webull monthly statements...');
    const allStatements = await client.listStatements(accountId);
    const fromMonth = fromDate.slice(0, 7);
    const relevant = allStatements.filter(
      (st) => st.id && (!st.date || !/^\d{4}-\d{2}$/.test(st.date) || st.date >= fromMonth),
    );
    if (relevant.length === 0) {
      return { rows: [], invalid: [], checkpoints: [] };
    }

    const parsed: WebullParsedStatement[] = [];
    const statementIssues: InvalidSourceTransaction[] = [];

    for (let i = 0; i < relevant.length; i += 1) {
      const st = relevant[i];
      const label = st.showName || st.date || String(st.id);
      onProgress(`Parsing Webull statement ${i + 1} of ${relevant.length} (${label})...`);
      try {
        const pdfBuffer = await client.downloadStatementPdf(accountId, String(st.id));
        const pages = await extractPdfPages(pdfBuffer);
        const result = parseStatementPages(pages, accountId);
        if (result) {
          parsed.push(result);
        } else {
          debugLog(`[Webull] Unrecognized PDF statement format for ${label} (${pages.length} text stream(s))`);
          statementIssues.push({
            date: st.date && /^\d{4}-\d{2}$/.test(st.date) ? `${st.date}-01` : undefined,
            description: `Webull PDF statement ${label}`,
            reasons: ['Unrecognized Webull PDF statement format (the statement layout may have changed).'],
          });
        }
      } catch (error) {
        const message = (error as Error).message || 'Unknown error';
        debugLog(`[Webull] Failed to parse statement ${label}:`, message);
        statementIssues.push({
          date: st.date && /^\d{4}-\d{2}$/.test(st.date) ? `${st.date}-01` : undefined,
          description: `Webull PDF statement ${label}`,
          reasons: [`Could not parse Webull PDF statement (${message}).`],
        });
      }
    }

    const allActivities = parsed.flatMap((s) => s.activities);
    const { rows, invalid } = await buildStatementActivityRows(allActivities, fromDate);
    const checkpoints = consolidateMonthlyCheckpoints(parsed);
    return { rows, invalid: [...invalid, ...statementIssues], checkpoints };
  } catch (error) {
    const message = (error as Error).message || 'Unknown error';
    debugLog('[Webull] Monthly statements unavailable:', message);
    return {
      rows: [],
      invalid: [
        {
          description: 'Webull monthly PDF statements',
          reasons: [`Could not fetch Webull monthly statements (${message}).`],
        },
      ],
      checkpoints: [],
    };
  }
}

/**
 * Drop statement transfer rows that duplicate a native `/funding/transfer/list`
 * transfer on the same date, currency, and amount.
 */
function deduplicateStatementTransfers(
  fundingRows: WebullSettledRow[],
  statementRows: WebullSettledRow[],
): WebullSettledRow[] {
  if (fundingRows.length === 0) return statementRows;
  const fundingKeys = new Set(fundingRows.map((r) => `${r.date}|${r.currency}|${r.amount.toFixed(2)}`));
  return statementRows.filter((row) => {
    if (row.kind !== 'transfer') return true;
    const key = `${row.date}|${row.currency}|${row.amount.toFixed(2)}`;
    return !fundingKeys.has(key);
  });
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
};

export default syncHooks;
