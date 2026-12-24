/**
 * Canada Life activities as Monarch transactions.
 *
 * @module integrations/canadalife/sinks/monarch/transactions
 */

import { debugLog, formatDate, parseLocalDate } from '../../../../core/utils';
import type { InvalidSourceTransaction, SyncCallbacks } from '../../../types';
import type { CanadaLifeApi } from '../../source/api';
import { CanadaLifeTokenExpiredError } from '../../source/errors';
import type { CanadaLifeActivity } from '../../source/types';

/** A contribution not invested yet. The two spaces are Canada Life's own. */
const AWAITING_INVESTMENT = 'New contribution  - awaiting investment';

const ACTIVITY_CATEGORIES: Record<string, string> = {
  'New contribution': 'Buy',
  'New contribution (reversed)': 'Sell',
  [AWAITING_INVESTMENT]: 'Buy',
  'You switched from another subgroup/plan': 'Buy',
  'You switched to another subgroup/plan': 'Sell',
  'You switched from another investment': 'Buy',
  'You switched to another investment': 'Sell',
};

/** The shape the orchestrator uploads */
export interface ProcessedCanadaLifeTransaction {
  date: string;
  merchant: string;
  originalStatement: string;
  amount: number;
  autoCategory: string;
  notes: string;
  isPending: boolean;
  /** `cl-tx:{hash}`, attached by the orchestrator */
  txHashId?: string;
  pendingId?: string;
  [key: string]: unknown;
}

export function isPendingActivity(activity: CanadaLifeActivity): boolean {
  return activity.Activity === AWAITING_INVESTMENT;
}

/**
 * The values a transaction ID is a hash of.
 *
 * Frozen: the IDs are stored in users' upload history and in Monarch notes, so
 * any change here would upload every past transaction again.
 */
export function getActivityIdFields(activity: CanadaLifeActivity): string[] {
  return [
    activity.Date || '',
    activity.Activity || '',
    String(activity.Amount || 0),
    activity.InvestmentVehicleAndAccountLongName || '',
    String(activity.Units || 0),
  ];
}

/** Fund name without the `-Member` or `-Employer` ending. */
export function sanitizeInvestmentVehicleName(name: string | undefined): string {
  return (name || '').replace(/-(member|employer)$/i, '');
}

export function mapActivityToCategory(activityType: string | undefined): string {
  return ACTIVITY_CATEGORIES[activityType || ''] || 'Uncategorized';
}

/** `YYYY-MM-DD` of an activity date, which comes with or without a time. */
function toLocalDate(date: string | undefined): string {
  if (!date) return '';
  return formatDate(date.includes('T') ? new Date(date) : parseLocalDate(date));
}

function buildNotes(activity: CanadaLifeActivity): string {
  const type = activity.Activity || 'Unknown activity';
  // Nothing was bought yet, so there are no units and no price
  if (isPendingActivity(activity)) {
    return `${type} of $${activity.Amount} into ${activity.InvestmentVehicleAndAccountLongName}`;
  }

  const action = (activity.Amount || 0) >= 0 ? 'Bought' : 'Sold';
  const units = Math.abs(activity.Units || 0).toFixed(6);
  const price = (activity.InterestRateOrUnitPrice || 0).toFixed(6);
  const name = sanitizeInvestmentVehicleName(activity.InvestmentVehicleAndAccountLongName);
  const notes = `${type}: ${action} ${units} of ${name} @ ${price}`;
  return mapActivityToCategory(type) === 'Uncategorized' ? `${notes}\n'${type}'` : notes;
}

/** Convert one activity. Buys are positive and sells negative, as Canada Life has them. */
export function processActivity(
  activity: CanadaLifeActivity & { txHashId?: string },
): ProcessedCanadaLifeTransaction {
  const isPending = isPendingActivity(activity);
  return {
    date: toLocalDate(activity.Date),
    merchant: sanitizeInvestmentVehicleName(activity.InvestmentVehicleAndAccountLongName),
    originalStatement: activity.InvestmentVehicleAndAccountLongName || '',
    amount: activity.Amount || 0,
    autoCategory: mapActivityToCategory(activity.Activity),
    notes: buildNotes(activity),
    isPending,
    txHashId: activity.txHashId,
    ...(isPending ? { pendingId: activity.txHashId } : {}),
  };
}

/** Split a range into parts of at most one calendar year, the longest Canada Life accepts. */
export function generateDateChunks(startDate: string, endDate: string): Array<{ start: string; end: string }> {
  const chunks: Array<{ start: string; end: string }> = [];
  const lastDay = parseLocalDate(endDate);
  let start = parseLocalDate(startDate);

  while (start <= lastDay) {
    const yearLater = new Date(start);
    yearLater.setFullYear(yearLater.getFullYear() + 1);
    const end = yearLater > lastDay ? lastDay : yearLater;
    chunks.push({ start: formatDate(start), end: formatDate(end) });
    start = new Date(end);
    start.setDate(start.getDate() + 1);
  }
  return chunks;
}

/**
 * Load the activities of a date range, oldest first.
 *
 * A part that fails is reported as `invalid`: the rest still uploads, the last
 * sync date is held back so the part is loaded again, and pending transactions
 * missing from the incomplete list are not deleted from Monarch.
 *
 * @throws When no part could be loaded, or the session expired
 */
export async function fetchActivities(
  api: CanadaLifeApi,
  accountId: string,
  startDate: string,
  endDate: string,
  { onProgress, signal }: SyncCallbacks,
): Promise<{ activities: CanadaLifeActivity[]; invalid: InvalidSourceTransaction[] }> {
  const chunks = generateDateChunks(startDate, endDate);
  // Identical rows share one transaction ID, so they count once
  const activities = new Map<string, CanadaLifeActivity>();
  const invalid: InvalidSourceTransaction[] = [];

  for (const [index, { start, end }] of chunks.entries()) {
    onProgress(`Fetching activities (${index + 1}/${chunks.length})...`);
    try {
      const report = await api.loadActivityReport(accountId, start, end, signal);
      report.activities.forEach((activity) => {
        const key = getActivityIdFields(activity).join('|');
        if (!activities.has(key)) activities.set(key, activity);
      });
    } catch (error) {
      if (signal?.aborted) throw new Error('Cancelled', { cause: error });
      if (error instanceof CanadaLifeTokenExpiredError || chunks.length === 1) throw error;
      debugLog(`[Canada Life] Activities from ${start} to ${end} failed:`, (error as Error).message);
      invalid.push({
        date: start,
        description: `Activities from ${start} to ${end}`,
        reasons: [(error as Error).message],
      });
    }
  }
  if (invalid.length > 0 && invalid.length === chunks.length) throw new Error(invalid[0].reasons[0]);

  return {
    activities: [...activities.values()].sort((a, b) => toLocalDate(a.Date).localeCompare(toLocalDate(b.Date))),
    invalid,
  };
}
