/**
 * Balance reconstruction for Webull Canada from funding transfers and trade fees.
 *
 * Webull Canada's web portal does not expose a daily historical net liquidation
 * value endpoint. Instead, we reconstruct daily balances between `fromDate` and
 * `today` using external cash flows (deposits, withdrawals, and trade fees):
 *
 * - First sync (`baseline === null`): walks backward from today's real
 *   `currentBalance`, reversing each day's net cash flows so the history ends
 *   at the exact real balance today without inventing $0 days before funding.
 * - Later syncs (`baseline !== null`): starts the day after the previous sync's
 *   real balance and accumulates net cash flows forward, then ends with today's
 *   real balance (never overwriting previously uploaded real values).
 *
 * Buy/sell principal moves between cash and securities inside the account and
 * does not change net account value; only external transfers and fees do.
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

/** A real balance uploaded by a previous sync, as of end of `date`. */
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
  /** Start of the sync window */
  fromDate: string;
  today: string;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/**
 * Extract net external cash flows (funding transfers and trade fees) from
 * settled Webull rows.
 *
 * @param rows - Validated order and funding rows
 * @returns Signed cash flows
 */
export function cashFlowsFromRows(rows: WebullSettledRow[]): CashFlow[] {
  const flows: CashFlow[] = [];
  for (const row of rows) {
    if (row.kind === 'transfer') {
      flows.push({ date: row.date, amount: round2(row.amount) });
    } else if (row.fee > 0) {
      flows.push({ date: row.date, amount: -round2(row.fee) });
    }
  }
  return flows;
}

/**
 * Build a daily balance series ending with today's real balance.
 *
 * @param params - Balance reconstruction parameters
 * @returns Daily `{ date, amount }` series (unsigned/asset convention)
 */
export function buildBalanceSeries({
  currentBalance, flows, baseline, fromDate, today,
}: BuildSeriesParams): Array<{ date: string; amount: number }> {
  const todayEntry = { date: today, amount: round2(currentBalance) };
  const start = baseline ? formatDaysBeforeDate(baseline.date, -1) : fromDate;

  if (start >= today) return [todayEntry];
  if (baseline && fromDate > start) return [todayEntry];

  const flowsByDate = new Map<string, number>();
  for (const flow of flows) {
    if (flow.date >= start && flow.date <= today) {
      flowsByDate.set(flow.date, (flowsByDate.get(flow.date) ?? 0) + flow.amount);
    }
  }

  const series: Array<{ date: string; amount: number }> = [];

  if (baseline) {
    let running = baseline.amount;
    for (let day = start; day < today; day = formatDaysBeforeDate(day, -1)) {
      running += flowsByDate.get(day) ?? 0;
      series.push({ date: day, amount: round2(running) });
    }
    series.push(todayEntry);
    return series;
  }

  // First sync: walk backward from today's real balance so prior days reflect
  // the real balance minus subsequent net cash flows.
  const days: string[] = [];
  for (let day = start; day < today; day = formatDaysBeforeDate(day, -1)) {
    days.push(day);
  }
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
