/**
 * Open TD WebBroker orders as pending Monarch transactions.
 *
 * An open order is uploaded tagged "Pending". Both `/v3/orders` and settled
 * BUY/SELL activity rows carry TD's confirmation/order number (`orderNumber`,
 * e.g. `AB-123456`), so pending reconciliation keys on `(account, orderNumber)`
 * whenever available (falling back to account, trade date, side, security and
 * quantity when absent).
 *
 * Same-day `FILLED` orders from `/v3/orders` are kept in the pending list until
 * TD posts their settled activity row (typically overnight EOD), so they are
 * settled in place rather than prematurely deleted as cancelled; once the
 * settled row appears, `separateAndDeduplicateTransactions` drops the order
 * from pending automatically.
 *
 * @module integrations/tdwebbroker/sinks/monarch/pendingOrders
 */

import { tdDate } from '../../source/dates';
import type { TdOpenOrder } from '../../source/types';
import { securityOf, type TdActivityRow } from '../../source/activityRows';
import { DEAD_STATUS, type TdPendingOrder } from '../../source/openOrders';

/**
 * Pending-id fields: identical for an order and the activity row of its fill.
 * Frozen once released (the hash is stored in Monarch notes).
 *
 * @param tx - Raw pending order or raw activity row
 * @returns Ordered field values
 */
export function pendingIdFields(tx: Record<string, unknown>): string[] {
  if (tx.source === 'order') {
    const order = tx as unknown as TdPendingOrder;
    if (order.orderNumber) return [order.accountId, 'order', order.orderNumber];
    return [order.accountId, order.date, order.side, order.symbol, String(order.quantity)];
  }
  const row = tx as unknown as TdActivityRow;
  if (row.kind === 'buy' || row.kind === 'sell') {
    if (row.orderNumber) return [row.accountId, 'order', row.orderNumber];
    return [row.accountId, row.date, row.kind.toUpperCase(), securityOf(row), String(Math.abs(row.quantity ?? 0))];
  }
  // Not a trade: can never match an order.
  return [row.accountId, 'activity', row.referenceNumber];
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

/**
 * Convert a pending order to the shape the orchestrator uploads.
 *
 * @param order - Pending order (with `generatedId`)
 * @returns Normalized pending transaction
 */
export function processPendingOrder(order: TdPendingOrder): Record<string, unknown> {
  const price = order.limitPrice !== null ? ` @ ${order.limitPrice}` : '';
  const head = `${order.side} ${order.quantity} ${order.symbol} (${order.orderType || 'order'}${price}, ${order.status || 'open'})`;
  const summary = order.orderNumber ? `${head}, order ${order.orderNumber}` : head;
  const currency = String(order.currency || '')
    .trim()
    .toUpperCase();
  return {
    date: order.date,
    merchant: order.symbol,
    originalStatement: order.description || order.symbol,
    amount: order.amount,
    referenceNumber: order.generatedId || '',
    isPending: true,
    pendingId: order.generatedId || null,
    autoCategory: order.side === 'BUY' ? 'Buy' : 'Sell',
    notes: summary,
    tags: currency && currency !== 'CAD' ? [currency] : [],
  };
}
