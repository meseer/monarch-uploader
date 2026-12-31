/**
 * Everything TD lists of an account's activity in a window
 *
 * @module integrations/tdwebbroker/source/activity
 */

import { debugLog } from '../../../core/utils';
import type { TdApiClient } from './api';
import { earliestActivityDate, tdDate } from './dates';
import type { TdActivityRecord } from './types';

/**
 * Activity of the window: a dated search (posted history, at most two years
 * back) plus an undated one (adds today's rows).
 */
export async function fetchActivity(
  client: TdApiClient,
  accountId: string,
  fromDate: string,
  today: string,
): Promise<TdActivityRecord[][]> {
  const earliest = earliestActivityDate(today);
  const startDate = fromDate < earliest ? earliest : fromDate;
  if (startDate !== fromDate) {
    debugLog(`[TD WebBroker] Activity before ${earliest} is not available; starting there instead of ${fromDate}`);
  }
  return Promise.all([
    startDate <= today ? client.searchActivity(accountId, { startDate, endDate: today }) : [],
    client.searchActivity(accountId),
  ]);
}

/** What `fetchActivity` would have given from this day on. TD takes no dates for the second list. */
export function cutActivity([dated, recent]: TdActivityRecord[][], fromDate: string): TdActivityRecord[][] {
  const isSince = (date: string | null) => !date || date >= fromDate;
  return [dated.filter(({ tradeDate }) => isSince(tdDate(tradeDate))), recent];
}
