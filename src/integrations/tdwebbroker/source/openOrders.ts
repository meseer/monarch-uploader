/**
 * Open TD WebBroker orders, without those that can no longer fill.
 *
 * Same-day `FILLED` orders stay in the list until TD posts their activity row,
 * typically overnight.
 *
 * @module integrations/tdwebbroker/source/openOrders
 */

import { debugLog } from '../../../core/utils';
import { tdDate } from './dates';
import type { TdOpenOrder } from './types';

/** Order states that will never fill. */
export const DEAD_STATUS = /CANCEL|EXPIR|REJECT|DELETE/i;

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
