/**
 * Wealthsimple's own balance history, which most accounts have.
 *
 * @module integrations/wealthsimple/source/balanceHistory
 */

import { debugLog, getTodayLocal } from '../../../core/utils';
import { isCashLikeType } from '../accountTypes';
import type { WealthsimpleAccountBase } from '../types';
import wealthsimpleApi from './api';
import { addDays, type BalancePoint, getOpeningDate, oneYearBefore } from './dates';

/** Wealthsimple gives weekly balances for long ranges, so the last year is requested on its own */
async function requestHistory(
  account: WealthsimpleAccountBase,
  fromDate: string,
  today: string,
): Promise<BalancePoint[]> {
  const request = (from: string, to: string): Promise<BalancePoint[]> =>
    wealthsimpleApi.fetchBalanceHistory([account.id], account.currency!, from, to);
  const yearAgo = oneYearBefore(today);
  const isLong = addDays(fromDate, 365) < today;
  if (!isLong) return request(fromDate, today);

  const older = await request(fromDate, yearAgo);
  return [...older, ...(await request(yearAgo, today))];
}

/**
 * Wealthsimple's balance history of an account, loaded once.
 *
 * @param start - The earliest day that anyone needs
 * @returns The balances from a day on, ending with today's. Throws when there are none.
 */
export function openBalanceHistory(
  account: WealthsimpleAccountBase,
  start: string,
): (fromDate: string, currentBalance: number) => Promise<BalancePoint[]> {
  const today = getTodayLocal();
  const openingDate = getOpeningDate(account);
  const sinceOpened = (date: string): string => (openingDate && openingDate > date ? openingDate : date);
  let held: { since: string; points: BalancePoint[] } | null = null;

  async function request(since: string): Promise<BalancePoint[]> {
    held = { since, points: await requestHistory(account, since, today) };
    return held.points;
  }
  async function load(from: string): Promise<BalancePoint[]> {
    if (held && held.since <= from) return held.points;
    const earliest = sinceOpened(start);
    if (from <= earliest) return request(from);
    try {
      return await request(earliest);
    } catch (error) {
      // What is needed from further back must not cost the days that were asked for
      debugLog(`No balance history since ${earliest}, trying since ${from}:`, (error as Error).message);
      return request(from);
    }
  }

  return async (fromDate, currentBalance) => {
    const from = sinceOpened(fromDate);
    const history = (await load(from)).filter(({ date }) => date >= from);
    if (history.length === 0) throw new Error('No balance history available');

    // A later entry for the same day wins: the daily one, then today's balance.
    const byDate = new Map(history.map(({ date, amount }) => [date, amount]));
    byDate.set(today, currentBalance);
    const isPossible = ([date, amount]: [string, number]) =>
      date === today || amount >= 0 || !isCashLikeType(account.type);
    const balances = [...byDate].filter(isPossible);
    if (balances.length < byDate.size) {
      debugLog(`Left out ${byDate.size - balances.length} negative balances of a cash account`);
    }
    return balances.map(([date, amount]) => ({ date, amount })).sort((a, b) => a.date.localeCompare(b.date));
  };
}
