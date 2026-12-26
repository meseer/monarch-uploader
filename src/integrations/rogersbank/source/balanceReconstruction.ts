/**
 * Rogers Bank balance reconstruction (sink-agnostic)
 *
 * Rebuilds a daily balance history from settled activities for the first
 * sync. Rogers' activity list has no statement balances, so the history starts
 * at zero on the start date and adds each day's activity; a correction then
 * shifts it so today matches the balance Rogers reports. The correction is
 * zero when the activity list is complete and covers anything missing when it
 * is not (the API returns at most 1000 activities, or the start date is after
 * the account opened).
 *
 * Balances are in Rogers' sign: the amount owed, positive.
 *
 * @module integrations/rogersbank/source/balanceReconstruction
 */

import { debugLog, formatDate, getTodayLocal, parseLocalDate } from '../../../core/utils';
import type { RogersRawTransaction } from './transactions';

/** One day of reconstructed balance, in Rogers' sign */
export interface RogersBalanceEntry {
  date: string;
  amount: number;
}

/** Inputs for reconstructBalanceHistory */
interface ReconstructParams {
  /** Settled activities in the range */
  settled: RogersRawTransaction[];
  fromDate: string;
  toDate: string;
  /** Amount owed now, as Rogers reports it */
  currentBalance: number;
  /** Today as YYYY-MM-DD; injectable for tests */
  today?: string;
}

const roundCents = (value: number): number => Math.round(value * 100) / 100;

/** Sum of each day's activity amounts (Rogers: charges positive, payments negative) */
function totalsByDate(settled: RogersRawTransaction[]): Map<string, number> {
  const totals = new Map<string, number>();
  settled.forEach((tx) => {
    if (!tx.date) return;
    const amount = tx.amount?.value !== undefined ? parseFloat(String(tx.amount.value)) || 0 : 0;
    totals.set(tx.date, (totals.get(tx.date) || 0) + amount);
  });
  return totals;
}

/**
 * Reconstruct a daily balance history from settled activities.
 *
 * The correction applies from the first day with a balance, so the days
 * before any activity stay at zero.
 *
 * @returns One entry per day from fromDate to toDate, in Rogers' sign
 */
export function reconstructBalanceHistory({
  settled,
  fromDate,
  toDate,
  currentBalance,
  today = getTodayLocal(),
}: ReconstructParams): RogersBalanceEntry[] {
  const totals = totalsByDate(settled);
  const history: RogersBalanceEntry[] = [];
  const day = parseLocalDate(fromDate);
  const end = parseLocalDate(toDate);
  let running = 0;

  while (day <= end) {
    const date = formatDate(day);
    running += totals.get(date) || 0;
    history.push({ date, amount: roundCents(running) });
    day.setDate(day.getDate() + 1);
  }

  if (history.length === 0) return history;

  const todayEntry = history.find((entry) => entry.date === today) ?? history[history.length - 1];
  const correction = currentBalance - todayEntry.amount;
  if (correction !== 0) {
    debugLog(
      `[rogersbank] Balance correction applied: ${correction} (reconstructed ${todayEntry.amount}, actual ${currentBalance})`,
    );
  }

  let seenBalance = false;
  return history.map((entry) => {
    if (entry.amount !== 0) seenBalance = true;
    return { date: entry.date, amount: seenBalance ? roundCents(entry.amount + correction) : entry.amount };
  });
}
