/**
 * PC Financial pending ↔ settled matching.
 *
 * A purchase appears in three forms: pending (`/authorized-transactions`, real
 * authorization time with an Eastern offset), freshly posted (no
 * `pcbTransactionNumber` yet, and a time reduced to midnight) and settled (real
 * authorization time in UTC). All three carry the `authorizationCode`, which is
 * what the generated `pcf-tx:{hash}` ID is built from, together with a date and
 * the debit/credit direction.
 *
 * The date is the fragile part: the freshly posted midnight-only date may be
 * the merchant's local date rather than the Eastern date of the authorization,
 * so for a purchase made late in the evening it can be a day off. To keep the
 * full authorization time in charge, each transaction tries its own date, the
 * day before and the day after, and adopts the first whose ID has already been
 * uploaded (that ID was built when the purchase was first synced, usually from
 * its full pending time). Only a purchase never uploaded before keeps its own
 * date.
 *
 * @module integrations/pcfinancial/sinks/monarch/pendingMatching
 */

import { debugLog } from '../../../../core/utils';
import accountService from '../../../../services/common/accountService';
import { generatePendingTransactionId } from '../../../../services/common/pendingReconciliation';
import { getTransactionIdsFromArray } from '../../../../utils/transactionStorage';
import { extractUtcTimestamp, toSourceDate } from '../../source/transactionValidation';
import manifest from '../../manifest';

/** Day offsets tried, in order of preference: own date first. */
const CANDIDATE_DAY_OFFSETS = [0, -1, 1];

/**
 * Get the date a transaction's matching ID is built from: the adopted
 * `matchDate` when one was resolved, otherwise the Eastern date of its
 * authorization time.
 *
 * @param tx - Validated transaction
 * @returns `YYYY-MM-DD`, or null when the transaction has no usable authorization
 */
function getMatchDate(tx: Record<string, unknown>): string | null {
  if (typeof tx.matchDate === 'string') return tx.matchDate;
  const authorizedAt = extractUtcTimestamp(tx.authorizedTimestamp);
  return authorizedAt ? toSourceDate(authorizedAt) : null;
}

/**
 * Read a trimmed authorization code.
 *
 * @param tx - Validated transaction
 * @returns The code, or an empty string
 */
function getAuthorizationCode(tx: Record<string, unknown>): string {
  return typeof tx.authorizationCode === 'string' ? tx.authorizationCode.trim() : '';
}

/**
 * Build the field values hashed into the `pcf-tx` ID.
 *
 * Purchases hash `authorizationCode`, the match date (see the module comment)
 * and `debitCredit`. The amount is left out because it can change at
 * settlement (tips, fuel pre-authorizations). Posted transactions without an
 * authorization (payments, interest, fees) never had a pending version; they
 * hash by their own stable `pcbTransactionNumber` so they cannot collide with
 * anything.
 *
 * The inputs are frozen once released: the hash is written into Monarch notes
 * (see `buildHashMaps` in `services/common/pendingReconciliation`).
 *
 * @param tx - Validated pending, unsettled or settled transaction
 * @param matchDate - Date to use instead of the transaction's own
 * @returns Field values to hash
 */
function buildIdFields(tx: Record<string, unknown>, matchDate: string | null): string[] {
  const authorizationCode = getAuthorizationCode(tx);
  if (authorizationCode && matchDate) {
    return ['auth', authorizationCode, matchDate, String(tx.debitCredit ?? '')];
  }
  return ['posted', String(tx.transactionId ?? '')];
}

/**
 * Get the stable values that identify one card authorization, for the pending
 * transaction hash (the `getPendingIdFields` sync hook).
 *
 * @param tx - Validated transaction, with `matchDate` when one was resolved
 * @returns Field values to hash
 */
export function getPendingIdFields(tx: Record<string, unknown>): string[] {
  return buildIdFields(tx, getMatchDate(tx));
}

/**
 * Shift a `YYYY-MM-DD` date by whole days.
 *
 * @param date - Date to shift
 * @param days - Days to add (negative to subtract)
 * @returns Shifted date
 */
export function shiftDate(date: string, days: number): string {
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Read the `pcf-tx` IDs already uploaded for an account.
 *
 * @param accountId - Stable PC Financial account ID
 * @returns Uploaded pending IDs
 */
export function loadUploadedPendingIds(accountId: string): Set<string> {
  const accountData = accountService.getAccountData(manifest.id, accountId);
  const ids = getTransactionIdsFromArray((accountData?.uploadedTransactions as unknown[]) || []);
  const prefix = `${manifest.txIdPrefix}:`;
  return new Set([...ids].filter((id) => typeof id === 'string' && id.startsWith(prefix)));
}

/**
 * Attach `matchDate` to every transaction with an authorization: the first of
 * its own Eastern date, the day before and the day after whose ID is already
 * uploaded, or its own date when none is. A transaction whose ID was found
 * also gets `pendingIdUploaded: true`: its row is already in Monarch.
 *
 * @param transactions - Validated transactions
 * @param uploadedIds - `pcf-tx` IDs already uploaded for the account
 * @returns New transaction objects, in the same order
 */
export async function resolveMatchDates<T extends Record<string, unknown>>(
  transactions: T[],
  uploadedIds: Set<string>,
): Promise<T[]> {
  const prefix = manifest.txIdPrefix as string;
  return Promise.all(
    transactions.map(async (tx) => {
      const ownDate = getMatchDate({ ...tx, matchDate: undefined });
      if (!ownDate || !getAuthorizationCode(tx)) return tx;

      for (const offset of CANDIDATE_DAY_OFFSETS) {
        const candidate = shiftDate(ownDate, offset);
        const id = await generatePendingTransactionId(prefix, buildIdFields(tx, candidate));
        if (uploadedIds.has(id)) {
          if (offset !== 0) {
            debugLog(`[PC Financial] Matched authorization to uploaded ${id} using ${candidate} instead of ${ownDate}`);
          }
          return { ...tx, matchDate: candidate, pendingIdUploaded: true };
        }
      }
      return { ...tx, matchDate: ownDate };
    }),
  );
}
