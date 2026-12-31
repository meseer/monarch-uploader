/**
 * Rows of TD WebBroker's activity, validated and with an id of their own.
 *
 * Activity rows carry no id, so the reference id is a hash of
 * language-independent fields (account, trade date, action code, security,
 * quantity, net amount) plus an occurrence index for identical rows. The
 * description is never hashed: it is display text.
 *
 * Today's rows only come from an undated search, and older ones from dated
 * searches, so the two lists overlap. They are merged per hash key, keeping
 * as many copies of a key as the larger list has.
 *
 * Action codes not recognized yet are skipped and reported rather than
 * guessed: discovery saw only a transfer-in so far.
 *
 * @module integrations/tdwebbroker/source/activityRows
 */

import type { InvalidSourceTransaction } from '../../types';
import { tdDate } from './dates';
import type { TdActivityRecord } from './types';
import { generatePendingTransactionId } from '../../../core/transactionIds';

/** Prefix of the generated settled reference ids. */
export const ACTIVITY_ID_PREFIX = 'tdwebbroker';

export type ActivityKind = 'buy' | 'sell' | 'dividend' | 'interest' | 'fee' | 'transfer';

/** Action-code prefixes (upper case) and what they become in Monarch. */
const ACTION_RULES: Array<[RegExp, ActivityKind, string]> = [
  [/^BUY\b/, 'buy', 'Buy'],
  [/^SELL\b/, 'sell', 'Sell'],
  [/^DIV/, 'dividend', 'Dividends & Capital Gains'],
  [/^INT/, 'interest', 'Interest'],
  [/^(FEE|COMM|HST|GST)/, 'fee', 'Financial Fees'],
  [/^(TFR|TRANSFER|CONT|DEP|WDR|WITHDR)/, 'transfer', 'Transfer'],
];

/** A validated activity row. */
interface TdActivityRowBase extends TdActivityRecord {
  accountId: string;
  currency: string;
  date: string;
  actionCode: string;
  kind: ActivityKind;
  category: string;
  amount: number;
}

/** Order metadata attached to an activity row when matched to a TD order. */
export interface TdOrderInfo {
  orderType?: string;
  limitPrice?: number | null;
  averageFillPrice?: number | null;
  status?: string;
}

/** A validated activity row with its generated reference id. */
export interface TdActivityRow extends TdActivityRowBase {
  referenceNumber: string;
  orderNumber?: string;
  orderInfo?: TdOrderInfo;
  counterpartyCurrency?: string;
}

/** Options for `buildActivityRows`. */
export interface BuildActivityOptions {
  /** When true, `sources[0]` (dated EOD) supersedes later sources on dates it already covers. */
  authoritativeFirst?: boolean;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/**
 * Classify an action code.
 *
 * @param action - TD action code, e.g. `TFR-IN`
 * @returns Kind and Monarch category, or null when not recognized
 */
export function classifyAction(action: string): { kind: ActivityKind; category: string } | null {
  const code = String(action || '')
    .trim()
    .toUpperCase();
  const rule = ACTION_RULES.find(([pattern]) => pattern.test(code));
  return rule ? { kind: rule[1], category: rule[2] } : null;
}

/** Trailing TD confirmation/order number in a trade description, e.g. "AB-123456". */
const ORDER_NUMBER_SUFFIX = /(?:^|\s)([A-Z]{2}-\d{4,})\s*$/i;

/** Extract TD's trailing confirmation/order number from a trade description. */
export function extractOrderNumber(description?: string): string | null {
  const match = String(description || '').match(ORDER_NUMBER_SUFFIX);
  return match ? match[1].toUpperCase() : null;
}

/** Security identity of a row: symbol when present, else TD's security number. */
export function securityOf(record: TdActivityRecord): string {
  return String(record.symbol || record.securityNumber || '')
    .trim()
    .toUpperCase();
}

/** Whether a validated activity row represents an in-kind security transfer. */
export function isSecurityTransfer(
  row: Pick<TdActivityRow, 'kind' | 'quantity' | 'symbol' | 'securityNumber'>,
): boolean {
  return row.kind === 'transfer' && (Math.abs(row.quantity ?? 0) > 0 || Boolean(row.symbol || row.securityNumber));
}

/** Trade/effective date of a raw record, or empty string. */
function recordDate(record: TdActivityRecord): string {
  return tdDate(record.tradeDate) || tdDate(record.effectiveDate) || '';
}

/**
 * Collapse TD's paired offsetting ledger rows for an in-kind security transfer.
 * TD emits one cash/value leg (`quantity: 0`, no security, signed amount) and
 * one offsetting security leg (`quantity !== 0`, securityNumber, opposite-sign
 * amount) per account; together they represent one security transfer.
 */
function collapseSecurityTransfers(records: TdActivityRecord[]): TdActivityRecord[] {
  const consumed = new Set<number>();
  const collapsed: TdActivityRecord[] = [];
  for (let i = 0; i < records.length; i += 1) {
    if (consumed.has(i)) continue;
    const rec = records[i];
    const action = String(rec.action || '')
      .trim()
      .toUpperCase();
    const date = recordDate(rec);
    const amount = rec.netAmount;
    const isTransfer = classifyAction(action)?.kind === 'transfer';
    if (!isTransfer || !date || typeof amount !== 'number' || !Number.isFinite(amount) || amount === 0) {
      collapsed.push(rec);
      continue;
    }
    const isCashLeg = !securityOf(rec) && (rec.quantity ?? 0) === 0;
    const isSecLeg = Boolean(securityOf(rec)) && (rec.quantity ?? 0) !== 0;
    if (!isCashLeg && !isSecLeg) {
      collapsed.push(rec);
      continue;
    }
    const desc = String(rec.description || '')
      .trim()
      .toUpperCase();
    const matchIdx = records.findIndex((other, j) => {
      if (j <= i || consumed.has(j)) return false;
      if (recordDate(other) !== date) return false;
      if (
        String(other.action || '')
          .trim()
          .toUpperCase() !== action
      ) {
        return false;
      }
      if (
        String(other.description || '')
          .trim()
          .toUpperCase() !== desc
      ) {
        return false;
      }
      if (typeof other.netAmount !== 'number' || round2(amount + other.netAmount) !== 0) return false;
      const otherIsCash = !securityOf(other) && (other.quantity ?? 0) === 0;
      const otherIsSec = Boolean(securityOf(other)) && (other.quantity ?? 0) !== 0;
      return isCashLeg ? otherIsSec : otherIsCash;
    });
    if (matchIdx === -1) {
      collapsed.push(rec);
      continue;
    }
    consumed.add(matchIdx);
    const cashLeg = isCashLeg ? rec : records[matchIdx];
    const secLeg = isSecLeg ? rec : records[matchIdx];
    collapsed.push({
      ...cashLeg,
      securityNumber: secLeg.securityNumber,
      symbol: secLeg.symbol || cashLeg.symbol,
      quantity: secLeg.quantity,
    });
  }
  return collapsed;
}

/**
 * Collapse TD's REAL_TIME `$0` partial-fill leg into its sibling non-zero trade
 * leg on the same `(date, action, security)` so the combined quantity and net
 * amount match the consolidated END_OF_DAY record.
 */
function collapseZeroSplitFills(records: TdActivityRecord[]): TdActivityRecord[] {
  const zeroByKey = new Map<string, number[]>();
  const keyOf = (rec: TdActivityRecord): string | null => {
    const action = String(rec.action || '')
      .trim()
      .toUpperCase();
    const kind = classifyAction(action)?.kind;
    const date = recordDate(rec);
    const sec = securityOf(rec);
    if ((kind !== 'buy' && kind !== 'sell') || !date || !sec) return null;
    if (typeof rec.quantity !== 'number' || !Number.isFinite(rec.quantity) || rec.quantity === 0) return null;
    return `${date}|${action}|${sec}|${Math.sign(rec.quantity)}`;
  };
  records.forEach((rec, idx) => {
    const key = keyOf(rec);
    if (key && rec.netAmount === 0) zeroByKey.set(key, [...(zeroByKey.get(key) ?? []), idx]);
  });
  if (zeroByKey.size === 0) return records;

  const consumed = new Set<number>();
  const updates = new Map<number, TdActivityRecord>();
  records.forEach((rec, idx) => {
    const key = keyOf(rec);
    if (!key || typeof rec.netAmount !== 'number' || rec.netAmount === 0) return;
    const zeroIndices = zeroByKey.get(key);
    if (!zeroIndices) return;
    let totalQty = Number(rec.quantity);
    for (const zIdx of zeroIndices) {
      consumed.add(zIdx);
      totalQty += Number(records[zIdx].quantity);
    }
    zeroByKey.delete(key);
    updates.set(idx, { ...rec, quantity: totalQty });
  });
  return records.flatMap((rec, idx) => (consumed.has(idx) ? [] : [updates.get(idx) ?? rec]));
}

type Validated = { fields: string[]; row: TdActivityRowBase };

/** Validate one record; returns the reasons it cannot be used, or its hash fields. */
function validate(accountId: string, currency: string, record: TdActivityRecord): Validated | { reasons: string[] } {
  const reasons: string[] = [];
  const date = tdDate(record.tradeDate) || tdDate(record.effectiveDate);
  const amount = record.netAmount;
  const actionCode = String(record.action || '')
    .trim()
    .toUpperCase();
  const classification = classifyAction(actionCode);
  if (!date) reasons.push('It has no trade date.');
  if (typeof amount !== 'number' || !Number.isFinite(amount)) reasons.push('It has no net amount.');
  if (!actionCode) reasons.push('It has no action code.');
  else if (!classification) reasons.push(`Action "${actionCode}" is not supported yet.`);
  if (reasons.length > 0 || !date || !classification || typeof amount !== 'number') return { reasons };

  const quantity = typeof record.quantity === 'number' && Number.isFinite(record.quantity) ? record.quantity : 0;
  const orderNumber =
    classification.kind === 'buy' || classification.kind === 'sell'
      ? (extractOrderNumber(record.description) ?? undefined)
      : undefined;
  const fields = [accountId, date, actionCode, securityOf(record), trimmed(quantity, 6), amount.toFixed(2)];
  return {
    fields,
    row: {
      ...record,
      accountId,
      currency,
      date,
      actionCode,
      ...classification,
      amount: round2(amount),
      ...(orderNumber ? { orderNumber } : {}),
    },
  };
}

/**
 * Validate, merge and identify activity rows.
 *
 * @param accountId - Account number
 * @param currency - Account currency
 * @param sources - Record lists that may overlap (dated history, today's undated search)
 * @param options - Merge options
 * @returns Rows oldest-first, and records that could not be used
 */
export async function buildActivityRows(
  accountId: string,
  currency: string,
  sources: TdActivityRecord[][],
  options: BuildActivityOptions = {},
): Promise<{ rows: TdActivityRow[]; invalid: InvalidSourceTransaction[] }> {
  const invalid: InvalidSourceTransaction[] = [];
  // key → the copies from the source that has the most of them
  const merged = new Map<string, Validated[]>();
  const maxEodDate =
    options.authoritativeFirst && sources.length > 1
      ? (sources[0].map(recordDate).filter(Boolean).sort().at(-1) ?? null)
      : null;

  for (let s = 0; s < sources.length; s += 1) {
    const rawSource =
      s > 0 && maxEodDate
        ? sources[s].filter((rec) => {
            const d = recordDate(rec);
            return !d || d > maxEodDate;
          })
        : sources[s];
    const source = collapseZeroSplitFills(collapseSecurityTransfers(rawSource));
    const perSource = new Map<string, Validated[]>();
    for (const record of source) {
      const result = validate(accountId, currency, record);
      if ('reasons' in result) {
        invalid.push({
          date: tdDate(record.tradeDate) ?? undefined,
          description: String(record.description || record.action || 'Unknown activity'),
          amount: typeof record.netAmount === 'number' ? record.netAmount : undefined,
          reasons: result.reasons,
        });
      } else {
        const key = result.fields.join('|');
        perSource.set(key, [...(perSource.get(key) ?? []), result]);
      }
    }
    for (const [key, copies] of perSource) {
      if (copies.length > (merged.get(key)?.length ?? 0)) merged.set(key, copies);
    }
  }

  const rows: TdActivityRow[] = [];
  for (const copies of merged.values()) {
    for (let i = 0; i < copies.length; i += 1) {
      const referenceNumber = await generatePendingTransactionId(ACTIVITY_ID_PREFIX, [
        ...copies[i].fields,
        String(i + 1),
      ]);
      rows.push({ ...copies[i].row, referenceNumber });
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  // A record rejected by both lists is the same record: report it once.
  const seen = new Set<string>();
  const uniqueInvalid = invalid.filter((item) => {
    const key = `${item.date}|${item.description}|${item.amount}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { rows, invalid: uniqueInvalid };
}

/** Format a number without trailing zeros. */
export function trimmed(value: number, max: number): string {
  return Number(value.toFixed(max)).toString();
}
