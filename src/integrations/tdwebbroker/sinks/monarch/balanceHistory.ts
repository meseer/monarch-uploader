/**
 * Balance history from the WebBroker performance chart.
 *
 * The chart's balance trend (`balanceTrendChart.DOLLAR_PORTFOLIO`) gives
 * coarse points since the account opened. Discovery saw it only on a new
 * account, where points carried `date` and `marketChange` but no value
 * (plan Q3), so the value is read from several likely field names; points
 * without one are dropped. `marketChange` is a change, never a balance.
 *
 * @module integrations/tdwebbroker/sinks/monarch/balanceHistory
 */

import { tdDate } from '../../source/dates';
import type { TdBalanceTrendPoint } from '../../source/types';

/** Likely names of the point's market value, most specific first. */
const VALUE_FIELDS = ['marketValue', 'totalMarketValue', 'endingMarketValue', 'balance', 'value', 'amount'];

/** A dated balance in the account's own sign convention. */
export interface BalancePoint {
  date: string;
  amount: number;
}

/**
 * Market value of a trend point.
 *
 * @param point - Trend point
 * @returns The value, or null when the point has none
 */
export function trendPointValue(point: TdBalanceTrendPoint): number | null {
  for (const field of VALUE_FIELDS) {
    const raw = point[field];
    const value = raw && typeof raw === 'object' ? (raw as { amount?: unknown }).amount : raw;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

/**
 * Build the balance series to upload.
 *
 * @param params - Inputs
 * @param params.points - Chart points
 * @param params.rate - Conversion rate to CAD (1 for CAD accounts)
 * @param params.currentBalance - Today's balance, already in CAD
 * @param params.fromDate - Start of the sync window
 * @param params.after - Only keep points after this date (the previous upload), if set
 * @param params.today - Today, `YYYY-MM-DD`
 * @returns Points oldest-first, ending with today's balance
 */
export function buildTrendSeries({
  points, rate, currentBalance, fromDate, after = null, today,
}: {
  points: TdBalanceTrendPoint[];
  rate: number;
  currentBalance: number;
  fromDate: string;
  after?: string | null;
  today: string;
}): BalancePoint[] {
  const byDate = new Map<string, number>();
  for (const point of points) {
    const date = tdDate(point.date);
    const value = trendPointValue(point);
    if (date && value !== null && date >= fromDate && date < today && (!after || date > after)) {
      byDate.set(date, Math.round(value * rate * 100) / 100);
    }
  }
  byDate.set(today, currentBalance);
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, amount]) => ({ date, amount }));
}
