/**
 * Validation of the transactions export rows.
 *
 * Columns are read by position because the header text is localized:
 * A date, B type, C amount, D contribution type, E unit value, F investment
 * option, G number of units.
 *
 * @module integrations/ia/source/transactionRows
 */

import type { InvalidSourceTransaction } from '../../types';
import type { XlsxCell } from './xlsx';
import type { IaTransactionRow } from './types';
import { subKeyFor } from './subAccounts';

export const EXPECTED_COLUMNS = 7;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isBlankRow(row: XlsxCell[]): boolean {
  return row.every((cell) => cell === null || cell === '');
}

function asText(cell: XlsxCell | undefined): string {
  return typeof cell === 'string' ? cell.trim() : '';
}

function asNumber(cell: XlsxCell | undefined): number | null {
  return typeof cell === 'number' && Number.isFinite(cell) ? cell : null;
}

/**
 * Convert one worksheet row to a validated transaction row.
 *
 * @param row - Cells of one data row
 * @returns The row, or the list of reasons it is invalid
 */
function parseRow(row: XlsxCell[]): { row: IaTransactionRow } | { reasons: string[] } {
  const reasons: string[] = [];
  const date = asText(row[0]);
  const amount = asNumber(row[2]);
  const unitValue = asNumber(row[4]);
  const units = asNumber(row[6]);
  const accountLabel = asText(row[3]);

  if (!DATE_PATTERN.test(date)) reasons.push('the date is not in YYYY-MM-DD format');
  if (amount === null) reasons.push('the amount is not a number');
  if (unitValue === null) reasons.push('the unit value is not a number');
  if (units === null) reasons.push('the number of units is not a number');
  if (!accountLabel) reasons.push('the contribution type is missing');

  if (reasons.length > 0 || amount === null || unitValue === null || units === null) {
    return { reasons };
  }
  return {
    row: {
      date,
      typeLabel: asText(row[1]),
      amount,
      accountLabel,
      subKey: subKeyFor(accountLabel),
      unitValue,
      option: asText(row[5]),
      units,
    },
  };
}

/**
 * Validate the rows of the transactions worksheet.
 *
 * @param rows - Worksheet rows (first row is the header)
 * @returns Valid rows and a report of invalid ones (without identifiers)
 * @throws When the sheet does not have the expected column layout
 */
export function parseTransactionRows(rows: XlsxCell[][]): {
  rows: IaTransactionRow[];
  invalid: InvalidSourceTransaction[];
} {
  if (rows.length === 0) return { rows: [], invalid: [] };

  const header = rows[0];
  if (header.length < EXPECTED_COLUMNS) {
    throw new Error(
      `iA transactions export has ${header.length} columns, expected ${EXPECTED_COLUMNS}. The portal export format may have changed.`,
    );
  }

  const valid: IaTransactionRow[] = [];
  const invalid: InvalidSourceTransaction[] = [];

  rows.slice(1).forEach((cells) => {
    if (isBlankRow(cells)) return;
    const parsed = parseRow(cells);
    if ('row' in parsed) {
      valid.push(parsed.row);
      return;
    }
    const date = asText(cells[0]);
    invalid.push({
      ...(DATE_PATTERN.test(date) ? { date } : {}),
      description: asText(cells[1]) || 'Unknown transaction',
      reasons: parsed.reasons,
    });
  });

  return { rows: valid, invalid };
}
