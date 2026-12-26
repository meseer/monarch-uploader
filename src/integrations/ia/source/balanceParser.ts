/**
 * Balance page parsing.
 *
 * The portal has no JSON API, so the balance is read from the server-rendered
 * balance page. The parse relies on structure (row classes, table layout) and
 * never on localized labels; money is parsed for both English (`$1,234.56`)
 * and French (`1 234,56 $`) formatting.
 *
 * @module integrations/ia/source/balanceParser
 */

import type { IaBalancePage, IaSubBalance } from './types';
import { subKeyFor } from './subAccounts';

const MONEY_TOKEN = /[-\u2212]?\s*\$?\s*\d[\d\s\u00a0\u202f.,]*\d\s*\$?|[-\u2212]?\s*\$?\s*\d\s*\$?/;
const WHITESPACE = /[\s\u00a0\u202f]/g;

/**
 * Find the first money-looking token in a piece of text.
 *
 * @param text - Text such as `$1,234.56` or `1 234,56 $`
 * @returns The token, or null
 */
export function extractMoneyToken(text: string): string | null {
  const match = (text || '').match(MONEY_TOKEN);
  return match ? match[0].trim() : null;
}

/**
 * Parse an English or French formatted dollar amount.
 *
 * @param text - Amount text, e.g. `$1,234.56`, `1 234,56 $`, `-$5.00`
 * @returns The numeric value
 * @throws When no number can be read
 */
export function parseMoney(text: string): number {
  const original = String(text ?? '');
  let cleaned = original.replace(WHITESPACE, '').replace(/[$+]/g, '');
  const negative = /^[-\u2212]/.test(cleaned) || /^\(.*\)$/.test(cleaned);
  cleaned = cleaned.replace(/[-\u2212()]/g, '');

  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    // Both present: whichever comes last is the decimal separator.
    const decimal = lastComma > lastDot ? ',' : '.';
    const grouping = decimal === ',' ? /\./g : /,/g;
    cleaned = cleaned.replace(grouping, '').replace(decimal, '.');
  } else if (lastComma >= 0) {
    // Comma only: a decimal comma when followed by 1-2 digits, otherwise grouping.
    cleaned = /,\d{1,2}$/.test(cleaned) ? cleaned.replace(',', '.').replace(/,/g, '') : cleaned.replace(/,/g, '');
  }

  const value = Number(cleaned);
  if (cleaned === '' || !Number.isFinite(value)) {
    throw new Error(`iA portal: could not read the amount "${original.trim().slice(0, 40)}".`);
  }
  return negative ? -value : value;
}

/** Read the first amount in a cell, ignoring the small-screen duplicate. */
function readCellAmount(cell: Element): number | null {
  const clone = cell.cloneNode(true) as Element;
  clone.querySelectorAll('.show-for-small-only').forEach((el) => el.remove());
  const token = extractMoneyToken(clone.textContent || '') ?? extractMoneyToken(cell.textContent || '');
  return token ? parseMoney(token) : null;
}

/** Parse the "Balance by contribution type" table, when present. */
function parseSubBalances(doc: Document): IaSubBalance[] {
  const tables = Array.from(doc.querySelectorAll('table.tableBlock'));
  for (const table of tables) {
    const rows = Array.from(table.querySelectorAll('tbody tr'));
    const balances: IaSubBalance[] = [];
    for (const row of rows) {
      const cells = row.querySelectorAll('td');
      const amount = cells.length >= 2 ? readCellAmount(cells[1]) : null;
      const label = cells[0]?.textContent?.replace(/\s+/g, ' ').trim() || '';
      if (label && amount !== null) {
        balances.push({ subKey: subKeyFor(label), subLabel: label, balance: amount });
      }
    }
    if (balances.length > 0) return balances;
  }
  return [];
}

/**
 * Parse the balance page.
 *
 * @param html - Balance page HTML
 * @returns Contract total and the per-contribution-type split
 * @throws When the total cannot be found (portal layout changed or not signed in)
 */
export function parseBalancePage(html: string): IaBalancePage {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const cell = doc.querySelector('.reerContainer table tr.lastLine td:last-child');
  const total = cell ? readCellAmount(cell) : null;
  if (total === null) {
    throw new Error(
      'iA portal: could not find the plan balance (.reerContainer table tr.lastLine). ' +
        'The portal layout may have changed, or you may be signed out.',
    );
  }
  return { total, subBalances: parseSubBalances(doc) };
}
