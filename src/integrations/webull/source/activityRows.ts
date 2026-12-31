/**
 * Webull Canada orders, transfers and statement activity as rows of one shape.
 *
 * Each filled order is one row in the native currency of the security (`CAD` or
 * `USD`). `BUY` is money out (negative: `-(filledAmount + fee)`);
 * `SELL` is money in (positive: `+(filledAmount - fee)`). Unfilled orders
 * (`Cancelled`, etc.) are ignored; malformed filled orders are skipped and
 * reported as invalid rather than guessed.
 *
 * Dates are derived from `filledTime0` (exact UTC epoch ms) in the user's
 * local timezone.
 *
 * @module integrations/webull/source/activityRows
 */

import type { InvalidSourceTransaction } from '../../types';
import type { WebullRawFundingTransfer, WebullRawOrderItem, WebullStatementActivity } from './types';
import { generatePendingTransactionId } from '../../../core/transactionIds';

export type WebullTradeAction = 'BUY' | 'SELL';

export type WebullRowKind = 'trade' | 'transfer' | 'interest' | 'dividend' | 'fee';

export type WebullRowAction = WebullTradeAction | 'DEPOSIT' | 'WITHDRAWAL' | 'INTEREST' | 'DIVIDEND' | 'FEE';

/** A validated Webull filled order, funding transfer, or statement cash activity row. */
export interface WebullOrderRow {
  kind: WebullRowKind;
  referenceNumber: string;
  date: string;
  action: WebullRowAction;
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

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Format a number without trailing zeros. */
export function trimmed(value: number, maxDecimals: number): string {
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
  const actionRaw = String(item.action || '')
    .trim()
    .toUpperCase();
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

  const symbol = String(item.ticker?.symbol || item.ticker?.disSymbol || '')
    .trim()
    .toUpperCase();
  const name = String(item.ticker?.name || item.ticker?.tinyName || '').trim();
  const currency = String(item.ticker?.currencyCode || 'CAD')
    .trim()
    .toUpperCase();
  const signedAmount = action === 'BUY' ? -round2(filledAmount + fee) : round2(filledAmount - fee);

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
    orderType: String(item.orderType || '')
      .trim()
      .toUpperCase(),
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
    if (
      !item ||
      String(item.status || '')
        .trim()
        .toLowerCase() !== 'filled'
    ) {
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

/** What `buildOrderRows` gives of a list that starts on this day. One without a date stays: nothing says that it is older. */
export function cutOrderRows(items: WebullRawOrderItem[], fromDate: string): ReturnType<typeof buildOrderRows> {
  const { rows, invalid } = buildOrderRows(items, fromDate);
  return { rows, invalid: invalid.filter(({ date }) => !date || date >= fromDate) };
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

const COMPLETED_TRANSFER_STATUSES = new Set(['COMPLETED', 'COMPLETE', 'SUCCESS', 'SUCCEEDED', 'SETTLED', 'FINISHED']);

/**
 * Normalize completed Webull funding transfers (deposits / withdrawals) into
 * settled rows.
 *
 * @param items - Raw transfer records from `/funding/transfer/list`
 * @param fromDate - Optional `YYYY-MM-DD` inclusive start date filter
 * @returns Valid transfer rows sorted oldest-first
 */
export function buildFundingRows(items: WebullRawFundingTransfer[], fromDate?: string): WebullSettledRow[] {
  const rows: WebullSettledRow[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    if (!item) continue;
    const status = String(item.status || '')
      .trim()
      .toUpperCase();
    if (status && !COMPLETED_TRANSFER_STATUSES.has(status)) continue;

    const id = String(item.transferId ?? item.id ?? '').trim();
    const date = parseTransferDate(item);
    const amount = toNumber(item.amount);
    if (!id || !date || amount === null || amount === 0) continue;

    const refId = `wb-transfer-${id}`;
    if (seen.has(refId)) continue;
    seen.add(refId);
    if (fromDate && date < fromDate) continue;

    const dir = String(item.direction || '')
      .trim()
      .toUpperCase();
    const isOut = dir === 'OUTGOING' || dir === 'OUT' || dir === 'WITHDRAW' || dir === 'WITHDRAWAL';
    const fee = Math.abs(toNumber(item.fee) ?? 0);
    const signedAmount = isOut ? -round2(Math.abs(amount)) : round2(Math.abs(amount));
    const currency = String(item.currency || 'CAD')
      .trim()
      .toUpperCase();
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

const TRADE_STATEMENT_ACTIVITIES = new Set(['BOUGHT', 'SOLD', 'BUY', 'SELL']);

interface ClassifiedStatementActivity {
  kind: Exclude<WebullRowKind, 'trade'>;
  action: Exclude<WebullRowAction, WebullTradeAction>;
  merchant: string;
}

/** Classify a non-trade PDF statement activity string into a Monarch row kind. */
function classifyStatementActivity(
  activity: string,
  description: string,
  amount: number,
): ClassifiedStatementActivity | 'skip' | null {
  const code = activity.trim().toUpperCase();
  if (TRADE_STATEMENT_ACTIVITIES.has(code)) return 'skip';

  if (code === 'INT' || code === 'INTEREST') {
    return { kind: 'interest', action: 'INTEREST', merchant: 'Interest' };
  }
  if (code === 'DIV' || code === 'DIVIDEND') {
    const cleaned = description.replace(/^DIV\s*-\s*/i, '').trim();
    return { kind: 'dividend', action: 'DIVIDEND', merchant: cleaned || 'Dividend' };
  }
  if (code === 'FEE' || code === 'WHT' || code === 'WITHHOLDING TAX' || code === 'TAX') {
    return { kind: 'fee', action: 'FEE', merchant: description.trim() || 'Webull Fee' };
  }
  if (
    code === 'TFI' ||
    code === 'TFR' ||
    code === 'TFO' ||
    code === 'TRANSFER IN' ||
    code === 'TRANSFER OUT' ||
    code === 'DEPOSIT' ||
    code === 'WITHDRAWAL' ||
    code === 'BONUS' ||
    code === 'REWARD'
  ) {
    const isOut = amount < 0 || code === 'TFO' || code === 'TRANSFER OUT' || code === 'WITHDRAWAL';
    return {
      kind: 'transfer',
      action: isOut ? 'WITHDRAWAL' : 'DEPOSIT',
      merchant: isOut ? 'Transfer Out' : 'Transfer In',
    };
  }
  return null;
}

/**
 * Convert non-trade monthly PDF statement activities into settled rows with
 * deterministic content-hashed reference IDs.
 *
 * Trades (`Bought`/`Sold`) are skipped because `/order/list` provides them with
 * exact fill timestamps and symbols. Zero-amount rows (such as in-kind ATON
 * share transfers) are skipped because they are not cash transactions.
 *
 * @param activities - Raw activity rows parsed from monthly PDF statements
 * @param fromDate - Optional `YYYY-MM-DD` inclusive start date filter
 * @returns Valid non-trade rows sorted oldest-first, plus any unknown activities
 */
export async function buildStatementActivityRows(
  activities: WebullStatementActivity[],
  fromDate?: string,
): Promise<{ rows: WebullSettledRow[]; invalid: InvalidSourceTransaction[] }> {
  const rows: WebullSettledRow[] = [];
  const invalid: InvalidSourceTransaction[] = [];
  const occurrenceCounts = new Map<string, number>();

  for (const item of activities) {
    if (!item || !item.tradeDate) continue;
    const amount = round2(item.amount);
    const classified = classifyStatementActivity(item.activity, item.description, amount);
    if (classified === 'skip') continue;

    // Include $0 in-kind share transfers (e.g. ATON) as $0 transfer markers with share count in notes.
    const isInKindShareTransfer = amount === 0 && classified?.kind === 'transfer' && item.quantity !== 0;
    if (amount === 0 && !isInKindShareTransfer) continue;

    if (!classified) {
      invalid.push({
        date: item.tradeDate,
        description: `${item.activity} ${item.description}`.trim(),
        amount,
        reasons: [`Unsupported Webull statement activity "${item.activity || 'unknown'}".`],
      });
      continue;
    }

    const baseKey = [
      item.tradeDate,
      item.currency,
      classified.kind,
      amount.toFixed(2),
      item.quantity ? trimmed(item.quantity, 6) : '',
      item.description.trim().toUpperCase(),
    ].join('|');
    const occ = occurrenceCounts.get(baseKey) ?? 0;
    occurrenceCounts.set(baseKey, occ + 1);

    if (fromDate && item.tradeDate < fromDate) continue;

    const refId = await generatePendingTransactionId('webull-stmt', [
      item.tradeDate,
      item.currency,
      classified.kind,
      amount.toFixed(2),
      item.description.trim().toUpperCase(),
      String(occ),
    ]);

    const securityName = isInKindShareTransfer
      ? item.description.replace(/^.*?\s+-\s+/, '').trim() || item.description.trim()
      : '';

    rows.push({
      kind: classified.kind,
      referenceNumber: refId,
      date: item.tradeDate,
      action: classified.action,
      symbol: securityName || classified.merchant,
      name: item.description.trim() || classified.merchant,
      currency: item.currency,
      quantity: item.quantity,
      avgPrice: item.price || null,
      filledAmount: Math.abs(amount),
      fee: 0,
      amount,
      orderType: 'STATEMENT',
      status: 'Settled',
    });
  }

  rows.sort((a, b) => a.date.localeCompare(b.date) || a.referenceNumber.localeCompare(b.referenceNumber));
  return { rows, invalid };
}
