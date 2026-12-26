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

import { debugLog } from '../../../../core/utils';
import { tdDate } from '../../source/dates';
import type { TdOpenOrder } from '../../source/types';
import { securityOf, type TdActivityRow } from './activity';

/** Order states that will never fill. */
const DEAD_STATUS = /CANCEL|EXPIR|REJECT|DELETE/i;

/** An open order normalized for the pending pipeline. */
export interface TdPendingOrder {
  source: 'order';
  orderId: string;
  orderNumber: string | null;
  accountId: string;
  currency: string;
  date: string;
  side: 'BUY' | 'SELL';
  symbol: string;
  description: string;
  quantity: number;
  amount: number;
  orderType: string;
  limitPrice: number | null;
  status: string;
  /** Attached by the orchestrator */
  generatedId?: string;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Estimated cash effect of an order in Monarch's sign convention. */
function estimateAmount(order: TdOpenOrder, side: 'BUY' | 'SELL', quantity: number): number | null {
  const estimate = order.orderEstimate || {};
  const commission = typeof estimate.commission === 'number' ? estimate.commission : 0;
  let principal = typeof estimate.principalValue === 'number' ? estimate.principalValue : null;
  if (principal === null && typeof order.extendedTerms?.limitPrice === 'number') {
    principal = order.extendedTerms.limitPrice * quantity;
  }
  if (side === 'BUY') {
    if (typeof estimate.total === 'number' && estimate.total !== 0) return -round2(Math.abs(estimate.total));
    return principal === null ? null : -round2(Math.abs(principal) + Math.abs(commission));
  }
  return principal === null ? null : round2(Math.abs(principal) - Math.abs(commission));
}

/**
 * Normalize open orders; drops orders that can no longer fill or have no
 * usable amount.
 *
 * @param orders - Orders of one account
 * @param currency - Account currency
 * @returns Pending orders
 */
export function normalizeOpenOrders(orders: TdOpenOrder[], currency: string): TdPendingOrder[] {
  const pending: TdPendingOrder[] = [];
  for (const order of orders) {
    const side = String(order.extendedTerms?.orderAction || '').toUpperCase();
    const status = String(order.orderStatus || '');
    const symbol = String(order.security?.symbol || order.security?.displayTicker || '')
      .trim()
      .toUpperCase();
    const quantity = Math.abs(Number(order.quantity) || 0);
    const date = tdDate(order.orderSubmissionDate);
    if ((side !== 'BUY' && side !== 'SELL') || DEAD_STATUS.test(status) || !symbol || !quantity || !date || !order.id) {
      debugLog('[TD WebBroker] Open order skipped:', { side, status, hasSymbol: Boolean(symbol), quantity, date });
      continue;
    }
    const amount = estimateAmount(order, side, quantity);
    if (amount === null) {
      debugLog('[TD WebBroker] Open order skipped: no amount estimate');
      continue;
    }
    const orderNumber =
      String(order.orderNumber || '')
        .trim()
        .toUpperCase() || null;
    pending.push({
      source: 'order',
      orderId: String(order.id),
      orderNumber,
      accountId: order.accountNumber,
      currency,
      date,
      side,
      symbol,
      description: String(order.security?.description || '').trim(),
      quantity,
      amount,
      orderType: String(order.extendedTerms?.orderType || ''),
      limitPrice: typeof order.extendedTerms?.limitPrice === 'number' ? order.extendedTerms.limitPrice : null,
      status,
    });
  }
  return pending.sort((a, b) => a.date.localeCompare(b.date));
}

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
