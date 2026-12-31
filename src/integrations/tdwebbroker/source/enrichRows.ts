/**
 * What TD tells of an activity row in other places: its order, its symbol and
 * the other currency side of a journal
 *
 * @module integrations/tdwebbroker/source/enrichRows
 */

import { debugLog, getTodayLocal } from '../../../core/utils';
import { fetchActivity } from './activity';
import type { TdApiClient } from './api';
import { buildActivityRows, isSecurityTransfer, type TdActivityRow } from './activityRows';
import { tdDate } from './dates';
import { normalizePosition } from './positions';
import type { TdAccount, TdOpenOrder, TdPositionsSnapshot } from './types';
import { DEAD_STATUS } from './openOrders';

/**
 * Fill missing ticker symbols on activity rows from a `securityNumber → symbol` map
 * (for example, built from the account's positions).
 *
 * @param rows - Validated activity rows
 * @param symbolBySecurityId - Uppercased TD security number → ticker symbol
 * @returns Activity rows with `symbol` attached where resolved
 */
export function enrichSecuritySymbols(rows: TdActivityRow[], symbolBySecurityId: Map<string, string>): TdActivityRow[] {
  if (symbolBySecurityId.size === 0) return rows;
  return rows.map((row) => {
    if (row.symbol || !row.securityNumber) return row;
    const symbol = symbolBySecurityId.get(String(row.securityNumber).trim().toUpperCase());
    return symbol ? { ...row, symbol } : row;
  });
}

/**
 * Match in-kind security transfers against the sibling currency side of the
 * same account group so internal CAD↔USD journals can name both currencies.
 *
 * @param rows - Activity rows of the synced account
 * @param siblingRows - Activity rows of the sibling currency account
 * @param siblingCurrency - Currency of the sibling account (e.g. `USD`)
 * @returns Activity rows with `counterpartyCurrency` attached on matched journals
 */
export function matchSiblingTransfers(
  rows: TdActivityRow[],
  siblingRows: TdActivityRow[],
  siblingCurrency: string,
): TdActivityRow[] {
  const siblingTransfers = siblingRows.filter(isSecurityTransfer);
  if (siblingTransfers.length === 0 || !siblingCurrency) return rows;
  const used = new Set<number>();
  return rows.map((row) => {
    if (!isSecurityTransfer(row) || row.counterpartyCurrency) return row;
    const qty = Math.abs(Number(row.quantity) || 0);
    if (qty === 0) return row;
    const rowSec = String(row.securityNumber || '')
      .trim()
      .toUpperCase();
    const rowSym = String(row.symbol || '')
      .trim()
      .toUpperCase();
    const matchIdx = siblingTransfers.findIndex((sib, idx) => {
      if (used.has(idx)) return false;
      if (sib.date !== row.date) return false;
      if (row.amount >= 0 === sib.amount >= 0) return false;
      if (Math.abs(Number(sib.quantity) || 0) !== qty) return false;
      const sibSec = String(sib.securityNumber || '')
        .trim()
        .toUpperCase();
      const sibSym = String(sib.symbol || '')
        .trim()
        .toUpperCase();
      return (Boolean(rowSec) && rowSec === sibSec) || (Boolean(rowSym) && rowSym === sibSym);
    });
    if (matchIdx === -1) return row;
    used.add(matchIdx);
    return { ...row, counterpartyCurrency: siblingCurrency };
  });
}

/** Extract positive fill price or null. */
function positiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** Extract ticker symbol from a raw TD order. */
function orderSymbolOf(order: TdOpenOrder): string {
  return String(order.security?.symbol || order.security?.displayTicker || '')
    .trim()
    .toUpperCase();
}

/** Extract normalized confirmation/order number from a raw TD order. */
function orderNumberOf(order: TdOpenOrder): string {
  return String(order.orderNumber || '')
    .trim()
    .toUpperCase();
}

/** Whether a raw TD order matches a settled buy/sell activity row. */
function orderMatchesActivity(order: TdOpenOrder, row: TdActivityRow): boolean {
  if (DEAD_STATUS.test(String(order.orderStatus || ''))) return false;
  if (!orderSymbolOf(order)) return false;
  const orderNum = orderNumberOf(order);
  if (row.orderNumber && orderNum) return row.orderNumber === orderNum;
  const orderSide = String(order.extendedTerms?.orderAction || '').toUpperCase();
  const orderQty = Math.abs(Number(order.quantity) || 0);
  if (orderSide !== row.kind.toUpperCase() || orderQty !== Math.abs(row.quantity ?? 0)) {
    return false;
  }
  return tdDate(order.orderSubmissionDate) === row.date || tdDate(order.details?.lastUpdatedTimestamp) === row.date;
}

/**
 * Enrich settled buy/sell activity rows with ticker symbol and order details
 * from TD's orders feed (open + historical). Runs after `buildActivityRows` so
 * settled `referenceNumber` hashes remain unchanged across syncs, while
 * merchant names, trade notes, and pending-id reconciliation all get the real
 * ticker symbol and confirmation number instead of TD's internal `securityNumber`.
 *
 * @param rows - Settled activity rows
 * @param orders - Raw TD orders (including filled orders)
 * @returns Activity rows with `symbol`, `orderNumber`, and `orderInfo` attached when matched
 */
export function enrichActivityFromOrders(rows: TdActivityRow[], orders: TdOpenOrder[]): TdActivityRow[] {
  if (orders.length === 0) return rows;
  return rows.map((row) => {
    if ((row.kind !== 'buy' && row.kind !== 'sell') || row.orderInfo) return row;
    const match = orders.find((order) => orderMatchesActivity(order, row));
    if (!match) return row;
    const matchedOrderNumber = row.orderNumber || orderNumberOf(match) || undefined;
    return {
      ...row,
      symbol: row.symbol || orderSymbolOf(match),
      ...(matchedOrderNumber ? { orderNumber: matchedOrderNumber } : {}),
      orderInfo: {
        orderType: String(match.extendedTerms?.orderType || '') || undefined,
        limitPrice: positiveNumber(match.extendedTerms?.limitPrice),
        averageFillPrice: positiveNumber(match.extendedTerms?.averageFillPrice),
        status: String(match.orderStatus || '') || undefined,
      },
    };
  });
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
  loadPositions: () => Promise<TdPositionsSnapshot>,
): Promise<TdActivityRow[]> {
  let enriched = rows;
  const needsSymbols = enriched.some((row) => !row.symbol && Boolean(row.securityNumber));
  if (needsSymbols) {
    try {
      const snapshot = await loadPositions();
      enriched = enrichSecuritySymbols(enriched, buildPositionSymbolMap(snapshot.records, account.currency));
    } catch (error) {
      debugLog('[TD WebBroker] Positions unavailable for symbol lookup:', (error as Error).message);
    }
  }

  const transfers = enriched.filter(isSecurityTransfer);
  if (transfers.length === 0 || !account.groupNumber) return enriched;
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
      const siblingSources = await fetchActivity(client, sibling.accountId, earliest, getTodayLocal());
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

/** Rows with everything else that TD tells of them. Without an answer they stay as they are. */
export async function enrichRows(
  client: TdApiClient,
  account: TdAccount,
  rows: TdActivityRow[],
  {
    openOrders,
    loadHistoricalOrders,
    loadPositions,
    onProgress,
  }: {
    openOrders: TdOpenOrder[];
    loadHistoricalOrders: () => Promise<TdOpenOrder[]>;
    loadPositions: () => Promise<TdPositionsSnapshot>;
    onProgress: (message: string) => void;
  },
): Promise<TdActivityRow[]> {
  let enriched = enrichActivityFromOrders(rows, openOrders);
  if (enriched.some((row) => (row.kind === 'buy' || row.kind === 'sell') && !row.orderInfo)) {
    onProgress('Loading past orders from TD...');
    try {
      enriched = enrichActivityFromOrders(enriched, await loadHistoricalOrders());
    } catch (error) {
      debugLog('[TD WebBroker] Historical orders unavailable:', (error as Error).message);
    }
  }
  onProgress('Looking up securities and transfers...');
  return enrichTransferRows(client, account, enriched, loadPositions);
}
