/**
 * Canada Life activities as Monarch transactions.
 *
 * @module integrations/canadalife/sinks/monarch/transactions
 */

import type { CanadaLifeActivity } from '../../source/types';
import { AWAITING_INVESTMENT, isPendingActivity, toActivityDay } from '../../source/activities';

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
export function processActivity(activity: CanadaLifeActivity & { txHashId?: string }): ProcessedCanadaLifeTransaction {
  const isPending = isPendingActivity(activity);
  return {
    date: toActivityDay(activity),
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

/** Identical rows share one transaction ID, so Monarch gets them once. */
export function leaveOutRepeated(activities: CanadaLifeActivity[]): CanadaLifeActivity[] {
  const known = new Set<string>();
  return activities.filter((activity) => {
    const key = getActivityIdFields(activity).join('|');
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
}
