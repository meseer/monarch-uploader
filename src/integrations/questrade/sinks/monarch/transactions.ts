/**
 * Questrade orders and activity → Monarch transactions.
 *
 * A trade shows up twice: at once as an order, and later as an activity row.
 * Orders carry more detail, so an activity trade that an executed order covers
 * is left out. The two sources share no ID; they are matched by symbol, day
 * and action.
 *
 * @module integrations/questrade/sinks/monarch/transactions
 */

import { getForeignCurrencyTag } from '../../../../core/currency';
import type { QuestradeActivity, QuestradeOrder } from '../../source/types';
import { applyTransactionRule, getTransactionAmount, getTransactionDate, getTransactionId } from './transactionRules';
import { cleanString } from '../../source/text';

/** One transaction to upload, from either source. */
export type QuestradeSourceTransaction =
  | { kind: 'order'; referenceNumber: string; date: string; order: QuestradeOrder }
  | {
      kind: 'activity';
      referenceNumber: string;
      date: string;
      activity: QuestradeActivity;
      details: QuestradeActivity;
    };

/** A transaction in the shape the sync orchestrator uploads. */
export interface ProcessedQuestradeTransaction extends Record<string, unknown> {
  date: string;
  merchant: string;
  originalStatement: string;
  amount: number;
  referenceNumber: string;
  isPending: false;
  pendingId: '';
  /** Category set by the activity rules; null for orders */
  autoCategory: string | null;
  /** Order action (Buy, Sell...) to map to a category; null for activity */
  orderAction: string | null;
  notes: string;
  tags: string[];
}

/** Day of an order: the UTC day of its last update. */
function orderDate(order: QuestradeOrder): string {
  return cleanString(order.updatedDateTime).slice(0, 10);
}

function tradeSignature(symbol: unknown, date: string, action: unknown): string | null {
  const parts = [cleanString(symbol), date, cleanString(action)];
  return parts.every(Boolean) ? parts.join(':').toLowerCase() : null;
}

/** Executed orders as source transactions. */
export function toOrderTransactions(orders: QuestradeOrder[]): QuestradeSourceTransaction[] {
  return orders
    .filter((order) => order.status === 'Executed')
    .map((order) => ({ kind: 'order', referenceNumber: order.orderUuid, date: orderDate(order), order }));
}

/**
 * Leave out activity trades that an executed order covers. All executed orders
 * of the window count, uploaded before or not: the activity row usually
 * arrives after its order was uploaded.
 */
export function withoutOrderedTrades(activity: QuestradeActivity[], orders: QuestradeOrder[]): QuestradeActivity[] {
  const ordered = new Set(
    orders
      .filter((order) => order.status === 'Executed')
      .map((order) => tradeSignature(order.security?.symbol, orderDate(order), order.action))
      .filter(Boolean),
  );
  return activity.filter((row) => {
    if (row.transactionType !== 'Trades') return true;
    const signature = tradeSignature(row.symbol, getTransactionDate(row), row.action);
    return !signature || !ordered.has(signature);
  });
}

/**
 * Leave out orders whose trade was uploaded before the order was known.
 *
 * It can take long until an order is filled. A sync that did not see such an
 * order yet uploaded its trade, and the order would be the same again.
 */
export function withoutUploadedTrades(
  orders: QuestradeOrder[],
  activity: QuestradeActivity[],
  uploadedIds: Set<string>,
): QuestradeOrder[] {
  const uploaded = activity
    .filter((row) => row.transactionType === 'Trades' && uploadedIds.has(getTransactionId(row)))
    .map((row) => tradeSignature(row.symbol, getTransactionDate(row), row.action));
  // Each trade stands for one order
  return orders.filter((order) => {
    if (order.status !== 'Executed' || uploadedIds.has(order.orderUuid)) return true;
    const signature = tradeSignature(order.security?.symbol, orderDate(order), order.action);
    const index = signature ? uploaded.indexOf(signature) : -1;
    if (index >= 0) uploaded.splice(index, 1);
    return index < 0;
  });
}

/** An activity row with its details (or the row itself when they are not needed). */
export function toActivityTransaction(
  activity: QuestradeActivity,
  details: QuestradeActivity = activity,
): QuestradeSourceTransaction {
  return {
    kind: 'activity',
    referenceNumber: getTransactionId(activity),
    date: getTransactionDate(activity, details),
    activity,
    details,
  };
}

function processOrder(
  order: QuestradeOrder,
): Pick<
  ProcessedQuestradeTransaction,
  'merchant' | 'originalStatement' | 'amount' | 'autoCategory' | 'orderAction' | 'notes' | 'tags'
> {
  const quantity = order.filledQuantity || 0;
  const price = order.averageFilledPrice || 0;
  const currency = order.security?.currency || '';
  const total = quantity * price;
  const merchant = order.security?.displayName || 'Unknown Security';
  const currencyTag = getForeignCurrencyTag(currency);
  return {
    merchant,
    originalStatement: merchant,
    amount: order.action === 'Sell' ? -Math.abs(total) : Math.abs(total),
    autoCategory: null,
    orderAction: order.action || 'Unknown',
    notes:
      `${order.orderStatement || ''} \nFilled ${quantity} @ ${price}, fees: ${order.totalFees || 0} ${currency}\nTotal: ${total} ${currency}`.trim(),
    tags: currencyTag ? [currencyTag] : [],
  };
}

function processActivity(activity: QuestradeActivity, details: QuestradeActivity): ReturnType<typeof processOrder> {
  const rule = applyTransactionRule(activity, details) as {
    merchant?: string;
    category?: string;
    originalStatement?: string;
    notes?: string;
    amountOverride?: number | string;
    currencyOverride?: string;
  };
  // A currency conversion uses its CAD side as the amount
  const amount = rule.amountOverride === undefined ? getTransactionAmount(details) : Number(rule.amountOverride) || 0;
  const currencyTag = rule.currencyOverride || getForeignCurrencyTag(details.net?.currencyCode);
  return {
    merchant: rule.merchant || 'Unknown',
    originalStatement: rule.originalStatement || '',
    amount,
    autoCategory: rule.category || 'Uncategorized',
    orderAction: null,
    notes: rule.notes || '',
    tags: currencyTag ? [currencyTag] : [],
  };
}

/** Convert a source transaction to the shape the orchestrator uploads. */
export function processQuestradeTransaction(tx: QuestradeSourceTransaction): ProcessedQuestradeTransaction {
  return {
    date: tx.date,
    referenceNumber: tx.referenceNumber,
    isPending: false,
    pendingId: '',
    ...(tx.kind === 'order' ? processOrder(tx.order) : processActivity(tx.activity, tx.details)),
  };
}
