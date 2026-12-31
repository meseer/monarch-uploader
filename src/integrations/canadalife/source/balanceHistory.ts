/**
 * Daily balances of a Canada Life plan.
 *
 * Canada Life has no balance history, only activity reports with an opening
 * and a closing balance, so the history takes many requests. Two things halve
 * their number: weekends are filled in from the business day before, and a
 * report's opening balance is the closing balance of the business day before
 * it, so every other business day is enough.
 *
 * @module integrations/canadalife/source/balanceHistory
 */

import { debugLog, formatDate, parseLocalDate } from '../../../core/utils';
import { CanadaLifeTokenExpiredError } from './errors';
import type { ActivityReport, DailyBalance } from './types';

/** Loads the report of one day */
type LoadDay = (day: string, signal?: AbortSignal) => Promise<ActivityReport>;

interface BalanceHistoryOptions {
  /** Business days loaded so far, and in total */
  onProgress?: (current: number, total: number) => void;
  signal?: AbortSignal;
}

function isWeekend(date: Date): boolean {
  return date.getDay() === 0 || date.getDay() === 6;
}

/** Every calendar day from `startDate` to `endDate`. */
function listDays(startDate: string, endDate: string): string[] {
  const days: string[] = [];
  const end = parseLocalDate(endDate);
  for (const day = parseLocalDate(startDate); day <= end; day.setDate(day.getDate() + 1)) {
    days.push(formatDate(day));
  }
  return days;
}

/** `date` itself, or the Friday before it when it falls on a weekend. */
export function lastBusinessDay(date: string): string {
  const day = parseLocalDate(date);
  while (isWeekend(day)) day.setDate(day.getDate() - 1);
  return formatDate(day);
}

/** Rethrow errors that every following request would hit too. */
function rethrowFatal(error: unknown, signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Cancelled', { cause: error });
  if (error instanceof CanadaLifeTokenExpiredError) throw error;
}

/** Closing balances of the business days; days that failed twice are left out. */
async function loadBusinessDays(
  loadDay: LoadDay,
  businessDays: string[],
  { onProgress, signal }: BalanceHistoryOptions,
): Promise<Map<string, number>> {
  const balances = new Map<string, number>();

  for (let i = 0; i < businessDays.length; i += 2) {
    onProgress?.(i + 1, businessDays.length);
    try {
      const report = await loadDay(businessDays[i], signal);
      balances.set(businessDays[i], report.closingBalance);
      if (i > 0) balances.set(businessDays[i - 1], report.openingBalance);
    } catch (error) {
      rethrowFatal(error, signal);
      debugLog(`[Canada Life] Balance of ${businessDays[i]} failed, will retry:`, (error as Error).message);
    }
  }

  // The last day of an even number of days, and days whose request failed
  for (const day of businessDays.filter((businessDay) => !balances.has(businessDay))) {
    try {
      balances.set(day, (await loadDay(day, signal)).closingBalance);
    } catch (error) {
      rethrowFatal(error, signal);
      // The newest balance is the one the sync is for: without it, fail and retry later
      if (day === businessDays[businessDays.length - 1]) throw error;
      debugLog(`[Canada Life] No balance for ${day}, the day before is carried over:`, (error as Error).message);
    }
  }
  return balances;
}

/**
 * Load the balance of every day in a range.
 *
 * @param loadDay - Loads the report of one day
 * @param startDate - First day, `YYYY-MM-DD`
 * @param endDate - Last day, `YYYY-MM-DD`
 * @param options - Progress callback and abort signal
 * @returns One balance per day, oldest first
 */
export async function loadBalanceHistory(
  loadDay: LoadDay,
  startDate: string,
  endDate: string,
  options: BalanceHistoryOptions = {},
): Promise<DailyBalance[]> {
  // Starting on a business day gives the weekend days before the first one a balance too
  const days = listDays(lastBusinessDay(startDate), endDate);
  const businessDays = days.filter((day) => !isWeekend(parseLocalDate(day)));
  const balances = await loadBusinessDays(loadDay, businessDays, options);

  const history: DailyBalance[] = [];
  let amount: number | undefined;
  for (const date of days) {
    amount = balances.get(date) ?? amount;
    if (amount !== undefined && date >= startDate) history.push({ date, amount });
  }
  return history;
}
