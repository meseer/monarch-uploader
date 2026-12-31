/**
 * What Canada Life's activities and date ranges mean
 *
 * @module integrations/canadalife/source/activities
 */

import { debugLog, formatDate, parseLocalDate } from '../../../core/utils';
import type { SyncCallbacks } from '../../types';
import { CanadaLifeTokenExpiredError } from './errors';
import type { ActivityReport, CanadaLifeActivity } from './types';

/** A contribution not invested yet. The two spaces are Canada Life's own. */
export const AWAITING_INVESTMENT = 'New contribution  - awaiting investment';

export function isPendingActivity(activity: CanadaLifeActivity): boolean {
  return activity.Activity === AWAITING_INVESTMENT;
}

/** `YYYY-MM-DD` of an activity, whose date comes with or without a time. Empty without a date. */
export function toActivityDay({ Date: date }: CanadaLifeActivity): string {
  if (!date) return '';
  return formatDate(date.includes('T') ? new Date(date) : parseLocalDate(date));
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

/** The activities of one part of a range, or why they could not be loaded */
interface ActivityPart {
  start: string;
  end: string;
  activities: CanadaLifeActivity[];
  error?: Error;
}

/**
 * Load the activities of a date range, a year at a time. A part that fails does
 * not stop the others.
 *
 * @throws When the sync was cancelled or the session expired
 */
export async function loadActivities(
  loadReport: (start: string, end: string, signal?: AbortSignal) => Promise<ActivityReport>,
  startDate: string,
  endDate: string,
  { onProgress, signal }: SyncCallbacks,
): Promise<ActivityPart[]> {
  const chunks = generateDateChunks(startDate, endDate);
  const parts: ActivityPart[] = [];
  for (const [index, { start, end }] of chunks.entries()) {
    onProgress(`Fetching activities (${index + 1}/${chunks.length})...`);
    try {
      const { activities } = await loadReport(start, end, signal);
      parts.push({ start, end, activities });
    } catch (error) {
      if (signal?.aborted) throw new Error('Cancelled', { cause: error });
      if (error instanceof CanadaLifeTokenExpiredError) throw error;
      debugLog(`[Canada Life] Activities from ${start} to ${end} failed:`, (error as Error).message);
      parts.push({ start, end, activities: [], error: error as Error });
    }
  }
  return parts;
}

export interface CutActivities {
  /** Oldest first. Canada Life can list one more than once. */
  activities: CanadaLifeActivity[];
  /** The times that could not be loaded */
  missing: Array<{ start: string; end: string; reason: string }>;
}

/**
 * What a load from this day on would have given.
 *
 * @throws When nothing from this day on could be loaded
 */
export function cutActivities(parts: ActivityPart[], from: string): CutActivities {
  const asked = parts.filter(({ end }) => end >= from);
  const failed = asked.filter(({ error }) => error);
  if (failed.length > 0 && failed.length === asked.length) throw failed[0].error;
  const isWhole = parts.every(({ start }) => start >= from);
  return {
    activities: asked
      .flatMap(({ activities }) => activities)
      .map((activity) => ({ activity, day: toActivityDay(activity) }))
      .filter(({ day }) => isWhole || day >= from)
      .sort((a, b) => a.day.localeCompare(b.day))
      .map(({ activity }) => activity),
    missing: failed.map(({ start, end, error }) => ({
      start: start > from ? start : from,
      end,
      reason: error!.message,
    })),
  };
}
