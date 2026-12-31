/**
 * What Canada Life's activities and date ranges mean
 *
 * @module integrations/canadalife/source/activities
 */

import { formatDate, parseLocalDate } from '../../../core/utils';
import type { CanadaLifeActivity } from './types';

/** A contribution not invested yet. The two spaces are Canada Life's own. */
export const AWAITING_INVESTMENT = 'New contribution  - awaiting investment';

export function isPendingActivity(activity: CanadaLifeActivity): boolean {
  return activity.Activity === AWAITING_INVESTMENT;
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
