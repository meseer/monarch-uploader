import { debugLog, getTodayLocal } from '../../../../core/utils';
import { applyBalanceSign } from '../../../../services/common/balanceUpload';
import type { SyncCallbacks, SyncHooks } from '../../../types';
import type { TdApiClient } from '../../source/api';
import { earliestActivityDate, tdDate } from '../../source/dates';
import type { TdAccount, TdActivityRecord, TdBalanceTrendPoint } from '../../source/types';
import {
  buildActivityRows,
  enrichSecuritySymbols,
  isSecurityTransfer,
  matchSiblingTransfers,
  processActivityRow,
  type ProcessedTdActivity,
  type TdActivityRow,
} from './activity';
import { buildTrendSeries } from './balanceHistory';
import { fetchTdPositions, holdingsHooks, normalizePosition } from './holdings';
import {
  enrichActivityFromOrders,
  normalizeOpenOrders,
  pendingIdFields,
  processPendingOrder,
  type TdPendingOrder,
} from './pendingOrders';

/** Chart points and the rate that converts them to CAD, for balance history. */
interface TrendMetadata {
  trendPoints: TdBalanceTrendPoint[];
  trendRate: number;
}

/** Balance trend for history; a failure only loses history, never the sync. */
async function fetchTrend(client: TdApiClient, accountId: string): Promise<TrendMetadata> {
  try {
    const trend = await client.getBalanceTrend(accountId);
    const trendRate = await client.getFxRate(trend.currency || 'CAD', 'CAD');
    return { trendPoints: trend.points, trendRate };
  } catch (error) {
    debugLog('[TD WebBroker] Balance trend unavailable:', (error as Error).message);
    return { trendPoints: [], trendRate: 1 };
  }
}

/**
 * Activity of the window: a dated search (posted history, at most two years
 * back) plus an undated one (adds today's rows).
 */
async function fetchActivity(
  client: TdApiClient,
  accountId: string,
  fromDate: string,
  today: string,
): Promise<TdActivityRecord[][]> {
  const earliest = earliestActivityDate(today);
  const startDate = fromDate < earliest ? earliest : fromDate;
  if (startDate !== fromDate) {
    debugLog(`[TD WebBroker] Activity before ${earliest} is not available; starting there instead of ${fromDate}`);
  }
  return Promise.all([
    startDate <= today ? client.searchActivity(accountId, { startDate, endDate: today }) : [],
    client.searchActivity(accountId),
  ]);
}

/** Open orders; without them the pending list is incomplete, which is not a failure. */
async function fetchOpenOrders(client: TdApiClient, account: TdAccount) {
  try {
    const rawOrders = await client.getOpenOrders(account.accountId);
    return { rawOrders, pending: normalizeOpenOrders(rawOrders, account.currency), sourceDataComplete: true };
  } catch (error) {
    // Without the order list, pending rows must not be read as cancelled.
    debugLog('[TD WebBroker] Open orders unavailable:', (error as Error).message);
    return { rawOrders: [], pending: [] as TdPendingOrder[], sourceDataComplete: false };
  }
}

/** Build a `securityNumber → tickerSymbol` map from raw position records. */
function buildPositionSymbolMap(records: Record<string, unknown>[], currency: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const record of records) {
    const pos = normalizePosition(record, currency);
    if (pos?.key && pos.symbol) map.set(pos.key.toUpperCase(), pos.symbol);
  }
  return map;
}

/**
 * Enrich security transfers (and any rows still missing a ticker symbol) with
 * ticker symbols from positions and opposing currencies from sibling accounts
 * in the same account group. Non-fatal on API failure.
 */
async function enrichTransferRows(
  client: TdApiClient,
  account: TdAccount,
  rows: TdActivityRow[],
  today: string,
): Promise<TdActivityRow[]> {
  let enriched = rows;
  const needsSymbols = enriched.some((row) => !row.symbol && Boolean(row.securityNumber));
  if (needsSymbols && client.getPositions) {
    try {
      const snapshot = await client.getPositions(account.accountId);
      enriched = enrichSecuritySymbols(enriched, buildPositionSymbolMap(snapshot.records, account.currency));
    } catch (error) {
      debugLog('[TD WebBroker] Positions unavailable for symbol lookup:', (error as Error).message);
    }
  }

  const transfers = enriched.filter(isSecurityTransfer);
  if (transfers.length === 0 || !account.groupNumber || !client.getAccountsSummary) return enriched;
  try {
    const accounts = await client.getAccountsSummary();
    const siblings = accounts.filter(
      (other) =>
        other.groupNumber === account.groupNumber &&
        other.accountId !== account.accountId &&
        other.currency !== account.currency,
    );
    const earliest = transfers.map((row) => row.date).sort()[0];
    for (const sibling of siblings) {
      const siblingSources = await fetchActivity(client, sibling.accountId, earliest, today);
      const { rows: siblingRows } = await buildActivityRows(sibling.accountId, sibling.currency, siblingSources, {
        authoritativeFirst: true,
      });
      enriched = matchSiblingTransfers(enriched, siblingRows, sibling.currency);
    }
  } catch (error) {
    debugLog('[TD WebBroker] Sibling transfer lookup unavailable:', (error as Error).message);
  }
  return enriched;
}

const syncHooks: SyncHooks = {
  async fetchTransactions(api: unknown, accountId: string, fromDate: string, { onProgress }: SyncCallbacks) {
    const client = api as TdApiClient;
    const today = getTodayLocal();
    const account = await client.getAccount(accountId);

    onProgress('Loading activity, orders and balance history from TD...');
    const [sources, { rawOrders, pending, sourceDataComplete }, metadata] = await Promise.all([
      fetchActivity(client, accountId, fromDate, today),
      fetchOpenOrders(client, account),
      fetchTrend(client, accountId),
    ]);
    const { rows, invalid } = await buildActivityRows(accountId, account.currency, sources, {
      authoritativeFirst: true,
    });
    const settled = rows.filter((row) => row.date >= fromDate);
    if (invalid.length > 0) {
      debugLog(
        `[TD WebBroker] ${invalid.length} activity row(s) skipped:`,
        invalid.map((item) => item.reasons.join(' ')),
      );
    }

    let enrichedSettled = enrichActivityFromOrders(settled, rawOrders);
    const needsOrderLookup = enrichedSettled.some(
      (row) => (row.kind === 'buy' || row.kind === 'sell') && !row.orderInfo,
    );
    if (needsOrderLookup && client.getHistoricalOrders) {
      onProgress('Loading past orders from TD...');
      try {
        const historical = await client.getHistoricalOrders(accountId);
        enrichedSettled = enrichActivityFromOrders(enrichedSettled, historical);
      } catch (error) {
        debugLog('[TD WebBroker] Historical orders unavailable:', (error as Error).message);
      }
    }
    onProgress('Looking up securities and transfers...');
    enrichedSettled = await enrichTransferRows(client, account, enrichedSettled, today);

    return {
      settled: enrichedSettled,
      pending,
      metadata: metadata as unknown as Record<string, unknown>,
      invalid,
      sourceDataComplete,
    };
  },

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

  // Start of the performance history, else as far back as activity goes.
  async suggestStartDate(api: unknown, accountId: string) {
    try {
      const trend = await (api as TdApiClient).getBalanceTrend(accountId);
      const start =
        tdDate(trend.startDate) ||
        trend.points
          .map((point) => tdDate(point.date))
          .filter(Boolean)
          .sort()[0];
      if (start) return { date: start, description: 'Start of the performance history' };
    } catch (error) {
      debugLog('[TD WebBroker] Could not read the performance history start:', (error as Error).message);
    }
    return { date: earliestActivityDate(getTodayLocal()), description: 'Oldest activity TD shows (2 years)' };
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

  fetchPositions: fetchTdPositions as SyncHooks['fetchPositions'],
  holdingsHooks,
};

export default syncHooks;
