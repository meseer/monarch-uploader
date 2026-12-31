/**
 * TD WebBroker activity → Monarch transactions.
 *
 * @module integrations/tdwebbroker/sinks/monarch/activity
 */

import { tdDate } from '../../source/dates';
import { isSecurityTransfer, securityOf, type TdActivityRow, trimmed } from '../../source/activityRows';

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
  tags: string[];
}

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

/** Display name for a security: ticker symbol first, then description, then TD security number. */
function securityLabel(row: TdActivityRow): string {
  const symbol = String(row.symbol || '')
    .trim()
    .toUpperCase();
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
    case 'transfer': {
      const isIn = row.amount >= 0;
      if (!isSecurityTransfer(row)) return isIn ? 'Transfer In' : 'Transfer Out';
      const label = securityLabel(row);
      const direction = isIn ? 'Transfer In' : 'Transfer Out';
      if (row.counterpartyCurrency && row.currency) {
        const flow = isIn
          ? `${row.currency} \u2190 ${row.counterpartyCurrency}`
          : `${row.currency} \u2192 ${row.counterpartyCurrency}`;
        return `${direction}: ${label} (${flow})`;
      }
      return `${direction}: ${label}`;
    }
    default:
      return description || 'TD Direct Investing';
  }
}

/** Trade or security-transfer details for Monarch notes. */
function tradeNotes(row: TdActivityRow): string {
  if (isSecurityTransfer(row)) {
    const direction = row.amount >= 0 ? 'TRANSFER IN' : 'TRANSFER OUT';
    return `${direction} ${trimmed(Math.abs(row.quantity ?? 0), 6)} ${securityLabel(row)}`.trim();
  }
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
  if (row.orderNumber) {
    parts.push(`order ${row.orderNumber}`);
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
  const currency = String(row.currency || '')
    .trim()
    .toUpperCase();
  const isForeign = Boolean(currency) && currency !== 'CAD';
  const notes = [tradeNotes(row), isForeign ? `Amount in ${currency}` : ''].filter(Boolean).join('\n');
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
    tags: isForeign ? [currency] : [],
  };
}
