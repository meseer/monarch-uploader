/**
 * Webull Canada rows → Monarch transactions, each in the native currency of
 * the security (`CAD` or `USD`).
 *
 * @module integrations/webull/sinks/monarch/transactions
 */

import { getForeignCurrencyTag } from '../../../../core/currency';
import { trimmed, type WebullOrderRow } from '../../source/activityRows';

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
  /** Extra Monarch tags: the currency code when the amount is not in CAD */
  tags: string[];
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
  const currencyTag = getForeignCurrencyTag(row.currency);
  const fxNote = currencyTag ? `Amount in ${currencyTag}` : '';
  const tags = currencyTag ? [currencyTag] : [];

  if (row.kind === 'transfer') {
    const sharePart = row.quantity > 0 ? `${trimmed(row.quantity, 6)} shares` : '';
    const defaultLabel = row.action === 'WITHDRAWAL' ? 'Transfer Out' : 'Transfer In';
    const merchant = row.quantity > 0 && row.symbol ? row.symbol : defaultLabel;
    const baseNote =
      row.quantity > 0
        ? row.name || merchant
        : row.name && row.name !== row.symbol
          ? `${row.symbol} (${row.name})`
          : row.symbol;
    const notes = [sharePart ? `${baseNote} — ${sharePart}` : baseNote, fxNote].filter(Boolean).join('\n');
    return {
      date: row.date,
      merchant,
      originalStatement: `${row.action} ${row.name || row.symbol}`.trim(),
      amount: row.amount,
      referenceNumber: row.referenceNumber,
      isPending: false,
      pendingId: null,
      autoCategory: 'Transfer',
      notes,
      details: `${row.action} (${row.currency}), ${row.orderType === 'STATEMENT' ? 'statement' : 'transfer'} ${row.referenceNumber}`,
      tags,
    };
  }

  if (row.kind === 'interest' || row.kind === 'dividend' || row.kind === 'fee') {
    const categoryByKind: Record<'interest' | 'dividend' | 'fee', string> = {
      interest: 'Interest',
      dividend: 'Dividends & Capital Gains',
      fee: 'Financial Fees',
    };
    const notes = [row.name, fxNote].filter(Boolean).join('\n');
    return {
      date: row.date,
      merchant: row.symbol,
      originalStatement: row.name || row.symbol,
      amount: row.amount,
      referenceNumber: row.referenceNumber,
      isPending: false,
      pendingId: null,
      autoCategory: categoryByKind[row.kind],
      notes,
      details: `${row.action} (${row.currency}), statement ${row.referenceNumber}`,
      tags,
    };
  }

  const notes = [buildTradeSummary(row), fxNote].filter(Boolean).join('\n');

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
    tags,
  };
}
