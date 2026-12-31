/**
 * Wealthsimple's own balance history, which most accounts have.
 *
 * @module integrations/wealthsimple/source/balanceHistory
 */

import { readOnce } from '../../../core/readCache';
import { debugLog, formatDate, getTodayLocal, parseLocalDate } from '../../../core/utils';
import { isCashLikeType } from '../accountTypes';
import wealthsimpleApi from './api';
import type { WealthsimpleAccountBase } from '../types';

export interface BalancePoint {
  date: string;
  amount: number;
}

/** A local date moved by some days */
export function addDays(date: string, days: number): string {
  const moved = parseLocalDate(date);
  moved.setDate(moved.getDate() + days);
  return formatDate(moved);
}

export function oneYearBefore(date: string): string {
  const moved = parseLocalDate(date);
  moved.setFullYear(moved.getFullYear() - 1);
  return formatDate(moved);
}

/** The day the account was opened, or null when unknown */
export function getOpeningDate({ createdAt }: Pick<WealthsimpleAccountBase, 'createdAt'>): string | null {
  return /^\d{4}-\d{2}-\d{2}/.exec(createdAt ?? '')?.[0] ?? null;
}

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
 * Wealthsimple's balance history for an account, ending with today's balance.
 * Throws when there is none.
 */
export async function loadBalanceHistory(
  account: WealthsimpleAccountBase,
  fromDate: string,
  currentBalance: number,
): Promise<BalancePoint[]> {
  const today = getTodayLocal();
  const openingDate = getOpeningDate(account);
  const from = openingDate && openingDate > fromDate ? openingDate : fromDate;
  const cached = await readOnce(
    `wealthsimple-balance-history:${account.id}:${today}`,
    async () => ({ since: from, points: await requestHistory(account, from, today) }),
    (earlier) => earlier.since <= from,
  );
  const history = cached.since === from ? cached.points : cached.points.filter(({ date }) => date >= from);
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
}
