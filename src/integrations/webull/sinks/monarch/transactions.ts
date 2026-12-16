/**
 * Webull Canada filled orders → Monarch transactions.
 *
 * Each filled order becomes one Monarch transaction in the native currency of
 * the security (`CAD` or `USD`). `BUY` is money out (negative: `-(filledAmount + fee)`);
 * `SELL` is money in (positive: `+(filledAmount - fee)`). Unfilled orders
 * (`Cancelled`, etc.) are ignored; malformed filled orders are skipped and
 * reported as invalid rather than guessed.
 *
 * Dates are derived from `filledTime0` (exact UTC epoch ms) in the user's
 * local timezone.
 *
 * @module integrations/webull/sinks/monarch/transactions
 */

import type { InvalidSourceTransaction } from '../../../types';
import type { WebullRawFundingTransfer, WebullRawOrderItem } from '../../source/types';

export type WebullTradeAction = 'BUY' | 'SELL';

/** A validated Webull filled order or funding transfer row. */
export interface WebullOrderRow {
  kind: 'trade' | 'transfer';
  referenceNumber: string;
  date: string;
  action: WebullTradeAction | 'DEPOSIT' | 'WITHDRAWAL';
  symbol: string;
  name: string;
  currency: string;
  quantity: number;
  avgPrice: number | null;
  filledAmount: number;
  fee: number;
  amount: number;
  orderType: string;
  status: string;
}

export type WebullSettledRow = WebullOrderRow;

/** Processed transaction in the shape the shared sync orchestrator uploads. */
export interface ProcessedWebullTransaction extends Record<string, unknown> {
  date: string;
  merchant: string;
  originalStatement: string;
  amount: number;
  referenceNumber: string;
  isPending: false;
  pendingId: null;
  autoCategory: string;
  notes: string;
  details: string;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Format a number without trailing zeros. */
function trimmed(value: number, maxDecimals: number): string {
  return Number(value.toFixed(maxDecimals)).toString();
}

/** Parse a finite number from a numeric string or number. */
function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Format an epoch millisecond timestamp as a local `YYYY-MM-DD` date string.
 *
 * @param epochMs - UTC epoch milliseconds
 * @returns Local calendar date `YYYY-MM-DD`, or null when invalid
 */
export function epochMsToLocalDate(epochMs: unknown): string | null {
  if (typeof epochMs !== 'number' || !Number.isFinite(epochMs) || epochMs <= 0) {
    return null;
  }
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return null;
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Validate one filled order item. */
function validateFilledOrder(item: WebullRawOrderItem): WebullOrderRow | { reasons: string[] } {
  const reasons: string[] = [];
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  const date = epochMsToLocalDate(item.filledTime0 ?? item.updateTime0 ?? item.createTime0);
  const actionRaw = String(item.action || '').trim().toUpperCase();
  const action: WebullTradeAction | null = actionRaw === 'BUY' || actionRaw === 'SELL' ? actionRaw : null;
  const filledAmount = toNumber(item.filledAmount);
  const quantity = toNumber(item.filledQuantity ?? item.totalQuantity);
  const avgPrice = toNumber(item.avgFilledPrice ?? item.lmtPrice);
  const fee = Math.abs(toNumber(item.fee) ?? 0);

  if (!id) reasons.push('Order is missing an id.');
  if (!date) reasons.push('Order is missing a valid fill timestamp.');
  if (!action) reasons.push(`Order action "${actionRaw || 'unknown'}" is not supported.`);
  if (filledAmount === null || filledAmount <= 0) reasons.push('Order is missing a positive filledAmount.');

  if (reasons.length > 0 || !date || !action || filledAmount === null) {
    return { reasons };
  }

  const symbol = String(item.ticker?.symbol || item.ticker?.disSymbol || '').trim().toUpperCase();
  const name = String(item.ticker?.name || item.ticker?.tinyName || '').trim();
  const currency = String(item.ticker?.currencyCode || 'CAD').trim().toUpperCase();
  const signedAmount = action === 'BUY'
    ? -round2(filledAmount + fee)
    : round2(filledAmount - fee);

  return {
    kind: 'trade',
    referenceNumber: id,
    date,
    action,
    symbol: symbol || name || 'Unknown security',
    name,
    currency,
    quantity: quantity ?? 0,
    avgPrice,
    filledAmount,
    fee,
    amount: signedAmount,
    orderType: String(item.orderType || '').trim().toUpperCase(),
    status: String(item.status || 'Filled').trim(),
  };
}

/**
 * Filter raw Webull order items to filled trades, deduplicate by order id, and
 * separate valid rows from invalid filled rows.
 *
 * @param items - Raw order items from `/order/list`
 * @param fromDate - Optional `YYYY-MM-DD` inclusive start date filter
 * @returns Valid rows sorted oldest-first, plus any invalid filled rows
 */
export function buildOrderRows(
  items: WebullRawOrderItem[],
  fromDate?: string,
): { rows: WebullOrderRow[]; invalid: InvalidSourceTransaction[] } {
  const rows: WebullOrderRow[] = [];
  const invalid: InvalidSourceTransaction[] = [];
  const seenIds = new Set<string>();

  for (const item of items) {
    if (!item || String(item.status || '').trim().toLowerCase() !== 'filled') {
      continue;
    }
    const result = validateFilledOrder(item);
    if ('reasons' in result) {
      invalid.push({
        date: epochMsToLocalDate(item.filledTime0 ?? item.createTime0) ?? undefined,
        description: `${item.action || 'Order'} ${item.ticker?.symbol || ''}`.trim(),
        amount: toNumber(item.filledAmount) ?? undefined,
        reasons: result.reasons,
      });
      continue;
    }
    if (seenIds.has(result.referenceNumber)) continue;
    seenIds.add(result.referenceNumber);
    if (fromDate && result.date < fromDate) continue;
    rows.push(result);
  }

  rows.sort((a, b) => a.date.localeCompare(b.date) || a.referenceNumber.localeCompare(b.referenceNumber));
  return { rows, invalid };
}

/** Parse a date from an epoch ms number or ISO/date string. */
function parseTransferDate(item: WebullRawFundingTransfer): string | null {
  const epoch = item.finishTime0 ?? item.updateTime0 ?? item.createTime0;
  if (typeof epoch === 'number' && Number.isFinite(epoch) && epoch > 0) {
    return epochMsToLocalDate(epoch);
  }
  const raw = item.finishTime ?? item.updateTime ?? item.createTime;
  if (typeof raw === 'number') return epochMsToLocalDate(raw);
  if (typeof raw === 'string' && raw.trim()) {
    const isoMatch = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
    if (isoMatch) return isoMatch[1];
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return epochMsToLocalDate(parsed);
  }
  return null;
}

const COMPLETED_TRANSFER_STATUSES = new Set([
  'COMPLETED', 'COMPLETE', 'SUCCESS', 'SUCCEEDED', 'SETTLED', 'FINISHED',
]);

/**
 * Normalize completed Webull funding transfers (deposits / withdrawals) into
 * settled rows.
 *
 * @param items - Raw transfer records from `/funding/transfer/list`
 * @param fromDate - Optional `YYYY-MM-DD` inclusive start date filter
 * @returns Valid transfer rows sorted oldest-first
 */
export function buildFundingRows(
  items: WebullRawFundingTransfer[],
  fromDate?: string,
): WebullSettledRow[] {
  const rows: WebullSettledRow[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    if (!item) continue;
    const status = String(item.status || '').trim().toUpperCase();
    if (status && !COMPLETED_TRANSFER_STATUSES.has(status)) continue;

    const id = String(item.transferId ?? item.id ?? '').trim();
    const date = parseTransferDate(item);
    const amount = toNumber(item.amount);
    if (!id || !date || amount === null || amount === 0) continue;

    const refId = `wb-transfer-${id}`;
    if (seen.has(refId)) continue;
    seen.add(refId);
    if (fromDate && date < fromDate) continue;

    const dir = String(item.direction || '').trim().toUpperCase();
    const isOut = dir === 'OUTGOING' || dir === 'OUT' || dir === 'WITHDRAW' || dir === 'WITHDRAWAL';
    const fee = Math.abs(toNumber(item.fee) ?? 0);
    const signedAmount = isOut ? -round2(Math.abs(amount)) : round2(Math.abs(amount));
    const currency = String(item.currency || 'CAD').trim().toUpperCase();
    const label = isOut ? 'Withdrawal' : 'Deposit';

    rows.push({
      kind: 'transfer',
      referenceNumber: refId,
      date,
      action: isOut ? 'WITHDRAWAL' : 'DEPOSIT',
      symbol: label,
      name: String(item.transferType || item.type || label).trim(),
      currency,
      quantity: 0,
      avgPrice: null,
      filledAmount: Math.abs(amount),
      fee,
      amount: signedAmount,
      orderType: '',
      status: String(item.status || 'Completed').trim(),
    });
  }

  rows.sort((a, b) => a.date.localeCompare(b.date) || a.referenceNumber.localeCompare(b.referenceNumber));
  return rows;
}

/** Build a human-readable trade summary note for Monarch. */
function buildTradeSummary(row: WebullOrderRow): string {
  const qtyPart = row.quantity > 0 ? `${trimmed(row.quantity, 6)} ` : '';
  const pricePart = row.avgPrice !== null ? ` @ ${trimmed(row.avgPrice, 6)}` : '';
  const typePart = row.orderType ? `${row.orderType}${pricePart}` : pricePart.trim();
  const detail = [typePart, row.status].filter(Boolean).join(', ');
  const head = `${row.action} ${qtyPart}${row.symbol}${detail ? ` (${detail})` : ''}`;
  const parts = [head];
  if (row.fee > 0) {
    parts.push(`fee ${row.fee.toFixed(2)}`);
  }
  return parts.join(', ');
}

/**
 * Convert a validated Webull filled order row into a Monarch upload transaction.
 *
 * @param row - Validated order row
 * @returns Processed transaction ready for Monarch CSV upload
 */
export function processOrderRow(row: WebullOrderRow): ProcessedWebullTransaction {
  if (row.kind === 'transfer') {
    const notes = [
      row.name && row.name !== row.symbol ? `${row.symbol} (${row.name})` : row.symbol,
      row.currency && row.currency !== 'CAD' ? `Amount in ${row.currency}` : '',
    ].filter(Boolean).join('\n');
    return {
      date: row.date,
      merchant: row.amount >= 0 ? 'Transfer In' : 'Transfer Out',
      originalStatement: `${row.action} ${row.name || row.symbol}`.trim(),
      amount: row.amount,
      referenceNumber: row.referenceNumber,
      isPending: false,
      pendingId: null,
      autoCategory: 'Transfer',
      notes,
      details: `${row.action} (${row.currency}), transfer ${row.referenceNumber}`,
    };
  }

  const notes = [
    buildTradeSummary(row),
    row.currency && row.currency !== 'CAD' ? `Amount in ${row.currency}` : '',
  ].filter(Boolean).join('\n');

  return {
    date: row.date,
    merchant: row.symbol,
    originalStatement: `${row.action} ${row.symbol}${row.name ? ` - ${row.name}` : ''}`,
    amount: row.amount,
    referenceNumber: row.referenceNumber,
    isPending: false,
    pendingId: null,
    autoCategory: row.action === 'BUY' ? 'Buy' : 'Sell',
    notes,
    details: `${row.action} ${row.symbol} (${row.currency}), order ${row.referenceNumber}`,
  };
}
