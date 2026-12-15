/**
 * TD WebBroker activity → Monarch transactions.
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
 * @module integrations/tdwebbroker/sinks/monarch/activity
 */

import { generatePendingTransactionId } from '../../../../services/common/pendingReconciliation';
import type { InvalidSourceTransaction } from '../../../types';
import { tdDate } from '../../source/dates';
import type { TdActivityRecord } from '../../source/types';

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
  orderInfo?: TdOrderInfo;
}

/** An activity row in the shape the orchestrator uploads. */
export interface ProcessedTdActivity extends Record<string, unknown> {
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
function trimmed(value: number, max: number): string {
  return Number(value.toFixed(max)).toString();
}

/**
 * Classify an action code.
 *
 * @param action - TD action code, e.g. `TFR-IN`
 * @returns Kind and Monarch category, or null when not recognized
 */
export function classifyAction(action: string): { kind: ActivityKind; category: string } | null {
  const code = String(action || '').trim().toUpperCase();
  const rule = ACTION_RULES.find(([pattern]) => pattern.test(code));
  return rule ? { kind: rule[1], category: rule[2] } : null;
}

/** Security identity of a row: symbol when present, else TD's security number. */
export function securityOf(record: TdActivityRecord): string {
  return String(record.symbol || record.securityNumber || '').trim().toUpperCase();
}

type Validated = { fields: string[]; row: TdActivityRowBase };

/** Validate one record; returns the reasons it cannot be used, or its hash fields. */
function validate(accountId: string, currency: string, record: TdActivityRecord): Validated | { reasons: string[] } {
  const reasons: string[] = [];
  const date = tdDate(record.tradeDate) || tdDate(record.effectiveDate);
  const amount = record.netAmount;
  const actionCode = String(record.action || '').trim().toUpperCase();
  const classification = classifyAction(actionCode);
  if (!date) reasons.push('It has no trade date.');
  if (typeof amount !== 'number' || !Number.isFinite(amount)) reasons.push('It has no net amount.');
  if (!actionCode) reasons.push('It has no action code.');
  else if (!classification) reasons.push(`Action "${actionCode}" is not supported yet.`);
  if (reasons.length > 0 || !date || !classification || typeof amount !== 'number') return { reasons };

  const quantity = typeof record.quantity === 'number' && Number.isFinite(record.quantity) ? record.quantity : 0;
  const fields = [accountId, date, actionCode, securityOf(record), trimmed(quantity, 6), amount.toFixed(2)];
  return {
    fields,
    row: {
      ...record, accountId, currency, date, actionCode, ...classification, amount: round2(amount),
    },
  };
}

/**
 * Validate, merge and identify activity rows.
 *
 * @param accountId - Account number
 * @param currency - Account currency
 * @param sources - Record lists that may overlap (dated history, today's undated search)
 * @returns Rows oldest-first, and records that could not be used
 */
export async function buildActivityRows(
  accountId: string,
  currency: string,
  sources: TdActivityRecord[][],
): Promise<{ rows: TdActivityRow[]; invalid: InvalidSourceTransaction[] }> {
  const invalid: InvalidSourceTransaction[] = [];
  // key → the copies from the source that has the most of them
  const merged = new Map<string, Validated[]>();

  for (const source of sources) {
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
      const referenceNumber = await generatePendingTransactionId(
        ACTIVITY_ID_PREFIX, [...copies[i].fields, String(i + 1)],
      );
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

/** Display name for a security: ticker symbol first, then description, then TD security number. */
function securityLabel(row: TdActivityRow): string {
  const symbol = String(row.symbol || '').trim().toUpperCase();
  const description = String(row.description || '').trim();
  return symbol || description || securityOf(row);
}

/** Merchant shown in Monarch. */
function merchantFor(row: TdActivityRow): string {
  const description = String(row.description || '').trim();
  switch (row.kind) {
  case 'buy':
  case 'sell':
  case 'dividend':
    return securityLabel(row) || 'Unknown security';
  case 'interest':
    return 'Interest';
  case 'transfer':
    return row.amount >= 0 ? 'Transfer In' : 'Transfer Out';
  default:
    return description || 'TD Direct Investing';
  }
}

/** Trade details: "BUY 10 XYZ (LIMIT @ 12.34, FILLED), commission 9.99". */
function tradeNotes(row: TdActivityRow): string {
  if (row.kind !== 'buy' && row.kind !== 'sell') return '';
  const head = `${row.kind.toUpperCase()} ${trimmed(Math.abs(row.quantity ?? 0), 6)} ${securityLabel(row)}`.trim();
  const info = row.orderInfo;
  let summary = head;
  if (info) {
    const price = typeof row.price === 'number' ? row.price : (info.averageFillPrice ?? info.limitPrice ?? null);
    const pricePart = typeof price === 'number' ? ` @ ${trimmed(price, 6)}` : '';
    const typePart = `${info.orderType || (pricePart ? 'order' : '')}${pricePart}`.trim();
    const detail = [typePart, info.status || ''].filter(Boolean).join(', ');
    if (detail) summary += ` (${detail})`;
  } else if (typeof row.price === 'number') {
    summary += ` @ ${trimmed(row.price, 6)}`;
  }
  const parts = [summary];
  if (typeof row.commission === 'number' && row.commission !== 0) {
    parts.push(`commission ${Math.abs(row.commission).toFixed(2)}`);
  }
  return parts.join(', ');
}

/**
 * Convert an activity row to the shape the orchestrator uploads. The amount
 * stays in the account's currency (USD rows say so in their notes).
 *
 * @param row - Validated row
 * @returns Normalized transaction
 */
export function processActivityRow(row: TdActivityRow): ProcessedTdActivity {
  const notes = [
    tradeNotes(row),
    row.currency && row.currency !== 'CAD' ? `Amount in ${row.currency}` : '',
  ].filter(Boolean).join('\n');
  return {
    date: row.date,
    merchant: merchantFor(row),
    originalStatement: String(row.description || row.actionCode),
    amount: row.amount,
    referenceNumber: row.referenceNumber,
    isPending: false,
    pendingId: null,
    autoCategory: row.category,
    notes,
    details: `${row.actionCode}${row.settlementDate ? `, settles ${tdDate(row.settlementDate)}` : ''}`,
  };
}
