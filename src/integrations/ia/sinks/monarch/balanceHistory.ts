/**
 * Balance reconstruction from contributions and withdrawals.
 *
 * The portal has no balance history, so the market value can't be rebuilt.
 * What can be rebuilt is the money going in and out: starting from a known
 * balance, each day's balance is that baseline plus the net cash flow since,
 * and the day of the sync is always the real balance.
 *
 * - First sync: the baseline is 0 on the start date.
 * - Later syncs: the baseline is the balance uploaded by the previous sync, so
 *   the series starts the day after it and never overwrites that real value.
 *
 * Only cash rows count. The fund rows (Buy/Sell) of a contribution just move
 * money between funds inside the plan, so counting them too would double count.
 *
 * See docs/design/integration/ia-integration-plan.md §4.
 *
 * @module integrations/ia/sinks/monarch/balanceHistory
 */

import { formatDaysBeforeDate } from '../../../../core/utils';
import type { IaSettledRow } from './transactions';

/** Money moving in (positive) or out (negative) of the account on a day. */
export interface CashFlow {
  date: string;
  amount: number;
}

/** A balance known to be real, as of the end of `date`. */
export interface BalanceBaseline {
  date: string;
  amount: number;
}

export interface BuildSeriesParams {
  /** Real balance today (raw, positive for an asset) */
  currentBalance: number;
  flows: CashFlow[];
  /** Balance of the previous sync, or null on the first sync */
  baseline: BalanceBaseline | null;
  /** Start of the fetched window; the first-sync series starts here */
  fromDate: string;
  today: string;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Row kinds that move money across the plan boundary (fees leave the plan too). */
const CASH_KINDS = new Set(['transfer-in', 'transfer-out', 'fee']);

/**
 * Extract the contributions and withdrawals (and fees) from classified rows.
 *
 * @param rows - Classified rows of one account
 * @returns Signed cash flows, in the order of the rows
 */
export function cashFlowsFromRows(rows: IaSettledRow[]): CashFlow[] {
  return rows
    .filter((row) => CASH_KINDS.has(row.kind))
    .map((row) => ({ date: row.date, amount: round2(row.sign * Math.abs(row.amount)) }));
}

/**
 * Build the daily balance series, ending with the real balance on `today`.
 *
 * Days before today carry the baseline plus the net flow up to and including
 * that day. The baseline's own day is excluded (it is already real), and so is
 * any flow dated that day or earlier, since the baseline already includes it.
 *
 * @returns Daily `{date, amount}` entries in raw (unsigned-by-convention) terms
 */
export function buildBalanceSeries({
  currentBalance,
  flows,
  baseline,
  fromDate,
  today,
}: BuildSeriesParams): Array<{ date: string; amount: number }> {
  const todayEntry = { date: today, amount: round2(currentBalance) };

  const start = baseline ? formatDaysBeforeDate(baseline.date, -1) : fromDate;
  // Nothing between the start and today (e.g. a second sync on the same day).
  if (start >= today) return [todayEntry];

  // A fetch window that begins after the baseline would miss flows in between.
  // Don't invent a history from partial data: just record today.
  if (baseline && fromDate > start) return [todayEntry];

  const sorted = flows
    .filter((flow) => flow.date >= start && flow.date < today)
    .sort((a, b) => a.date.localeCompare(b.date));

  const series: Array<{ date: string; amount: number }> = [];
  let running = baseline ? baseline.amount : 0;
  let next = 0;

  for (let day = start; day < today; day = formatDaysBeforeDate(day, -1)) {
    while (next < sorted.length && sorted[next].date <= day) {
      running += sorted[next].amount;
      next += 1;
    }
    series.push({ date: day, amount: round2(running) });
  }

  series.push(todayEntry);
  return series;
}
