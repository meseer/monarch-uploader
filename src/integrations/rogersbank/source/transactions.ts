/**
 * Rogers Bank activity helpers (sink-agnostic)
 *
 * Splits Rogers Bank activities into settled and pending, and gives pending
 * activities the local date settled ones use.
 *
 * @module integrations/rogersbank/source/transactions
 */

import { debugLog } from '../../../core/utils';

/** A Rogers Bank activity as the API returns it (loose: only fields used here) */
export interface RogersRawTransaction extends Record<string, unknown> {
  date?: string;
  activityId?: string;
  activityStatus?: string;
  activityType?: string;
  activityClassification?: string;
  activityCategory?: string;
  referenceNumber?: string;
  description?: string;
  cardNumber?: string;
  name?: { nameOnCard?: string };
  amount?: { value?: string | number; currency?: string };
  merchant?: { name?: string; categoryCode?: string; categoryDescription?: string; category?: string };
  foreign?: {
    originalAmount?: { value?: string; currency?: string };
    conversionMarkupRate?: number;
    conversionRate?: number | { source?: string; parsedValue?: number };
    exchangeFee?: { value?: string; currency?: string };
  };
}

/** Settled (APPROVED) and pending activities, oldest first */
export interface SeparatedActivities {
  settled: RogersRawTransaction[];
  pending: RogersRawTransaction[];
}

/** Whether the activity has settled */
export function isSettledTransaction(tx: RogersRawTransaction): boolean {
  return tx.activityStatus === 'APPROVED';
}

/** Whether the activity is still pending */
export function isPendingTransaction(tx: RogersRawTransaction): boolean {
  return tx.activityStatus === 'PENDING';
}

/**
 * Local date of a pending activity, from the timestamp in its activityId.
 *
 * A pending activity's `activityId` is base64 for `DT|2026-02-19T15:49:53-05:00`.
 * The offset makes daylight saving time automatic. This matters because pending
 * activities report `date` in Eastern Time while settled ones report it in the
 * user's local time zone: without the conversion an activity made near
 * midnight would get a different date, and so a different hash, once it
 * settles, and be uploaded twice.
 *
 * @param activityId - Base64 activity ID of a pending activity
 * @returns Date `YYYY-MM-DD` in the local time zone, or null if it cannot be read
 */
export function getLocalDateFromActivityId(activityId: string | undefined): string | null {
  if (!activityId) return null;

  try {
    const isoString = atob(activityId).replace(/^DT\|/, '');
    const dateObj = new Date(isoString);
    if (Number.isNaN(dateObj.getTime())) return null;

    const year = dateObj.getFullYear();
    const month = String(dateObj.getMonth() + 1).padStart(2, '0');
    const day = String(dateObj.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  } catch {
    return null;
  }
}

/**
 * Split activities into settled and pending, oldest first, and move each
 * pending activity to its local date. Activities with any other status are
 * left out.
 *
 * @param activities - Activities newest first, as Rogers returns them
 * @returns Settled and pending activities, oldest first (the order the sync
 *   orchestrator expects). Rogers' own order within a day is kept.
 */
export function separateActivities(activities: RogersRawTransaction[]): SeparatedActivities {
  const settled: RogersRawTransaction[] = [];
  const pending: RogersRawTransaction[] = [];

  [...activities].reverse().forEach((tx) => {
    if (isSettledTransaction(tx)) {
      settled.push(tx);
    } else if (isPendingTransaction(tx)) {
      const localDate = getLocalDateFromActivityId(tx.activityId);
      if (localDate && localDate !== tx.date) {
        debugLog(`[rogersbank] Pending activity date converted: ${tx.date} → ${localDate} (from activityId)`);
      }
      pending.push(localDate ? { ...tx, date: localDate } : tx);
    }
  });

  debugLog(`[rogersbank] Activities: ${settled.length} settled, ${pending.length} pending`);
  return { settled, pending };
}
