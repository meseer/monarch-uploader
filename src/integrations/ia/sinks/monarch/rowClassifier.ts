/**
 * Classification of transaction export rows.
 *
 * Only contributions have been observed in real data, so outflows (sells,
 * withdrawals, fees) are an educated guess built from several signals rather
 * than one assumption: the sign of the amount and units, and an EN/FR keyword
 * table on the type label. Signals that disagree, or a cash row with no
 * evidence of its direction, are skipped and reported, never guessed.
 *
 * See docs/design/integration/ia-integration-plan.md §5.2.
 *
 * @module integrations/ia/sinks/monarch/rowClassifier
 */

import type { IaTransactionRow } from '../../source/types';

export type RowKind = 'transfer-in' | 'transfer-out' | 'buy' | 'sell' | 'fee';

export type Classification =
  | { kind: RowKind; category: string; sign: 1 | -1 }
  | { skip: string };

/** Type-label keywords, matched on the lowercased, accent-stripped label. */
const OUTFLOW_LABEL = /withdraw|retrait|redemption|rachat|transfer.?out|transfert.?sortant/;
const FEE_LABEL = /\bfees?\b|\bfrais\b/;
const INFLOW_LABEL = /contribut|cotisation|transfer.?in|transfert.?entrant|deposit|depot/;

function normalizeLabel(label: string): string {
  return (label || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** A fund row carries units; a cash row has zero units and zero unit value. */
export function isFundRow(row: Pick<IaTransactionRow, 'units' | 'unitValue'>): boolean {
  return row.units !== 0 || row.unitValue !== 0;
}

/**
 * Decide what a row is and how it maps to Monarch.
 *
 * @param row - Validated export row
 * @returns The kind, Monarch category and sign, or a reason to skip it
 */
export function classifyRow(row: IaTransactionRow): Classification {
  const label = normalizeLabel(row.typeLabel);
  const outflowLabel = OUTFLOW_LABEL.test(label);
  const feeLabel = FEE_LABEL.test(label);
  const inflowLabel = INFLOW_LABEL.test(label);
  const negativeNumbers = row.amount < 0 || row.units < 0;
  const labelSaysOut = outflowLabel || feeLabel;

  if (row.amount === 0 && row.units === 0) return { skip: 'the amount is zero' };
  if (labelSaysOut && inflowLabel) return { skip: 'the transaction type is ambiguous' };
  if (negativeNumbers && inflowLabel && !labelSaysOut) {
    return { skip: 'the amount and the transaction type disagree about the direction' };
  }

  const outflow = negativeNumbers || labelSaysOut;

  if (isFundRow(row)) {
    return outflow
      ? { kind: 'sell', category: 'Sell', sign: 1 }
      : { kind: 'buy', category: 'Buy', sign: -1 };
  }

  if (outflow) {
    return feeLabel
      ? { kind: 'fee', category: 'Financial Fees', sign: -1 }
      : { kind: 'transfer-out', category: 'Transfer', sign: -1 };
  }
  if (inflowLabel) return { kind: 'transfer-in', category: 'Transfer', sign: 1 };
  return { skip: 'the direction of this cash transaction is unknown' };
}
