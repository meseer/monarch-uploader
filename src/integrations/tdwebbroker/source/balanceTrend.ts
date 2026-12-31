/**
 * Points of the WebBroker performance chart.
 *
 * The chart's balance trend (`balanceTrendChart.DOLLAR_PORTFOLIO`) gives
 * coarse points since the account opened. Discovery saw it only on a new
 * account, where points carried `date` and `marketChange` but no value
 * (plan Q3), so the value is read from several likely field names; points
 * without one are dropped. `marketChange` is a change, never a balance.
 *
 * @module integrations/tdwebbroker/source/balanceTrend
 */

import type { TdBalanceTrendPoint } from './types';

/** Likely names of the point's market value, most specific first. */
const VALUE_FIELDS = ['marketValue', 'totalMarketValue', 'endingMarketValue', 'balance', 'value', 'amount'];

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
