/**
 * Invalid Source Transactions
 *
 * Helpers for source transactions that a sync hook could not validate. They are
 * skipped (never uploaded, never marked as uploaded), reported in the progress
 * dialog, and hold `lastSyncDate` back so the next sync fetches them again.
 *
 * @module services/common/invalidTransactions
 */

import { debugLog } from '../../core/utils';
import type { InvalidSourceTransaction } from '../../integrations/types';

/** Maximum number of invalid transactions listed individually in the dialog. */
export const MAX_LISTED_INVALID_TRANSACTIONS = 5;

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Format one invalid transaction as a single dialog line.
 *
 * @param tx - Invalid transaction
 * @returns Line such as `2026-11-30 · NO FRILLS · $73.32: Unknown debit/credit indicator`
 */
function formatInvalidTransactionLine(tx: InvalidSourceTransaction): string {
  const parts = [tx.date || 'Unknown date'];
  if (tx.description) parts.push(tx.description);
  if (typeof tx.amount === 'number' && Number.isFinite(tx.amount)) {
    parts.push(`$${Math.abs(tx.amount).toFixed(2)}`);
  }
  return `• ${parts.join(' · ')}: ${tx.reasons.join('; ')}`;
}

/**
 * Build the progress dialog message describing skipped invalid transactions.
 *
 * @param invalid - Invalid transactions reported by the fetch hook
 * @returns Multi-line message, or an empty string when there are none
 */
export function formatInvalidTransactionsMessage(invalid: InvalidSourceTransaction[]): string {
  if (invalid.length === 0) return '';

  const noun = invalid.length === 1 ? 'transaction' : 'transactions';
  const lines = [`${invalid.length} ${noun} skipped, will retry next sync:`];
  invalid.slice(0, MAX_LISTED_INVALID_TRANSACTIONS).forEach((tx) => {
    lines.push(formatInvalidTransactionLine(tx));
  });
  const remaining = invalid.length - MAX_LISTED_INVALID_TRANSACTIONS;
  if (remaining > 0) {
    lines.push(`…and ${remaining} more`);
  }
  return lines.join('\n');
}

/**
 * Write invalid transactions to the debug log. Descriptions are left out so
 * merchant details stay out of logs.
 *
 * @param integrationId - Integration identifier
 * @param invalid - Invalid transactions reported by the fetch hook
 */
export function logInvalidTransactions(integrationId: string, invalid: InvalidSourceTransaction[]): void {
  invalid.forEach((tx, index) => {
    debugLog(
      `[orchestrator] ${integrationId} invalid transaction ${index + 1}/${invalid.length}` +
        ` (id=${tx.id ?? '<missing>'}, date=${tx.date ?? '<missing>'}): ${tx.reasons.join('; ')}`,
    );
  });
}

/**
 * Decide which `lastSyncDate` to save after a sync.
 *
 * The next sync fetches from `lastSyncDate - lookbackDays`, so holding
 * `lastSyncDate` at or before the earliest invalid transaction guarantees it is
 * fetched again. Valid transactions in that window are already in the dedup
 * store, so they are not uploaded twice.
 *
 * When an invalid transaction has no readable date, `lastSyncDate` is not
 * advanced: the previous value (or `fromDate` on a first sync) is kept, so the
 * next fetch window is the same as this one.
 *
 * @param params - Parameters
 * @param params.today - Today's date (`YYYY-MM-DD`)
 * @param params.fromDate - Start of this sync's fetch window (`YYYY-MM-DD`)
 * @param params.previousLastSyncDate - Stored `lastSyncDate` before this sync
 * @param params.invalid - Invalid transactions reported by the fetch hook
 * @returns Date to store as `lastSyncDate`
 */
export function resolveLastSyncDate({
  today,
  fromDate,
  previousLastSyncDate,
  invalid,
}: {
  today: string;
  fromDate: string;
  previousLastSyncDate?: string | null;
  invalid: InvalidSourceTransaction[];
}): string {
  if (invalid.length === 0) return today;

  const candidates = [today];
  for (const tx of invalid) {
    if (tx.date && ISO_DATE_PATTERN.test(tx.date)) {
      candidates.push(tx.date);
    } else {
      candidates.push(
        previousLastSyncDate && ISO_DATE_PATTERN.test(previousLastSyncDate) ? previousLastSyncDate : fromDate,
      );
    }
  }
  return candidates.sort()[0];
}
