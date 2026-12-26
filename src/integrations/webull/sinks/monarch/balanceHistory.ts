/**
 * Balance history builder for Webull Canada.
 *
 * Webull Canada's web portal does not expose a daily historical net liquidation
 * value endpoint. Instead:
 * - When real month-end closing CAD balances from monthly PDF statements
 *   (`checkpoints`) fall inside `[start, today)`, we emit ONLY those real
 *   month-end points plus today's real `currentBalance` — omitting intermediate
 *   days rather than linearly extrapolating or inventing balances (Monarch
 *   connects sparse balance points without treating omitted days as zero).
 * - When no monthly checkpoints fall in the window (for example, a brand-new
 *   account before its first monthly statement), we fall back to cash-flow
 *   reconstruction ending at today's real `currentBalance`.
 *
 * @module integrations/webull/sinks/monarch/balanceHistory
 */

import { formatDaysBeforeDate } from '../../../../core/utils';
import type { WebullSettledRow } from './transactions';

/** Net external cash flow into (+) or out of (-) the account on a calendar day. */
export interface CashFlow {
  date: string;
  amount: number;
}

/** A real balance as of end of `date` (previous sync baseline or monthly statement checkpoint). */
export interface BalanceBaseline {
  date: string;
  amount: number;
}

export interface BuildSeriesParams {
  /** Real total balance today (CAD, positive for an asset) */
  currentBalance: number;
  flows: CashFlow[];
  /** Balance of the previous sync, or null on first sync */
  baseline: BalanceBaseline | null;
  /** Optional real month-end CAD balances parsed from monthly PDF statements */
  checkpoints?: BalanceBaseline[];
  /** Start of the sync window */
  fromDate: string;
  today: string;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/**
 * Extract net external cash flows (transfers, interest, dividends, fees, and
 * trade commissions) from settled Webull rows.
 *
 * @param rows - Validated order, funding, and statement rows
 * @returns Signed cash flows
 */
export function cashFlowsFromRows(rows: WebullSettledRow[]): CashFlow[] {
  const flows: CashFlow[] = [];
  for (const row of rows) {
    if (row.kind !== 'trade') {
      flows.push({ date: row.date, amount: round2(row.amount) });
    } else if (row.fee > 0) {
      flows.push({ date: row.date, amount: -round2(row.fee) });
    }
  }
  return flows;
}

/** Collect all calendar dates in `[from, to)` ascending. */
function enumerateDays(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day < to; day = formatDaysBeforeDate(day, -1)) {
    days.push(day);
  }
  return days;
}

/**
 * Build a balance series ending with today's real balance.
 *
 * @param params - Balance history parameters
 * @returns `{ date, amount }` series (unsigned/asset convention)
 */
export function buildBalanceSeries({
  currentBalance,
  flows,
  baseline,
  checkpoints = [],
  fromDate,
  today,
}: BuildSeriesParams): Array<{ date: string; amount: number }> {
  const todayEntry = { date: today, amount: round2(currentBalance) };
  const start = baseline ? formatDaysBeforeDate(baseline.date, -1) : fromDate;

  if (start >= today) return [todayEntry];
  if (baseline && fromDate > start) return [todayEntry];

  // When real month-end statement checkpoints exist in the window, emit only
  // those real checkpoints plus today's real balance (no synthetic daily points).
  const activeCheckpoints = checkpoints
    .filter((cp) => cp.date >= start && cp.date < today)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (activeCheckpoints.length > 0) {
    const deduped = new Map<string, number>();
    for (const cp of activeCheckpoints) {
      deduped.set(cp.date, round2(cp.amount));
    }
    const series = Array.from(deduped.entries()).map(([date, amount]) => ({ date, amount }));
    series.push(todayEntry);
    return series;
  }

  const flowsByDate = new Map<string, number>();
  for (const flow of flows) {
    if (flow.date >= start && flow.date <= today) {
      flowsByDate.set(flow.date, (flowsByDate.get(flow.date) ?? 0) + flow.amount);
    }
  }

  if (baseline) {
    const series: Array<{ date: string; amount: number }> = [];
    let running = baseline.amount;
    for (const day of enumerateDays(start, today)) {
      running += flowsByDate.get(day) ?? 0;
      series.push({ date: day, amount: round2(running) });
    }
    series.push(todayEntry);
    return series;
  }

  const days = enumerateDays(start, today);
  let running = currentBalance - (flowsByDate.get(today) ?? 0);
  const backward: Array<{ date: string; amount: number }> = [];
  for (let i = days.length - 1; i >= 0; i -= 1) {
    const day = days[i];
    backward.push({ date: day, amount: round2(running) });
    running -= flowsByDate.get(day) ?? 0;
  }
  backward.reverse();
  backward.push(todayEntry);
  return backward;
}
