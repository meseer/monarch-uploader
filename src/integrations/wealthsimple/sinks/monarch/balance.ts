/**
 * Wealthsimple balance history.
 *
 * Most accounts have one at Wealthsimple. Credit cards and lines of credit do
 * not: theirs is rebuilt from transactions, starting at a balance checkpoint.
 */

import { readOnce } from '../../../../core/readCache';
import { debugLog, formatDate, getTodayLocal, parseLocalDate } from '../../../../core/utils';
import type { BalanceCheckpoint } from '../../../../types/monarch';
import { isCashLikeType } from '../../accountTypes';
import wealthsimpleApi from '../../source/api';
import type { WealthsimpleAccountBase } from '../../types';

export interface BalancePoint {
  date: string;
  amount: number;
}

const round = (amount: number): number => Math.round(amount * 100) / 100;

/** A local date moved by some days */
function addDays(date: string, days: number): string {
  const moved = parseLocalDate(date);
  moved.setDate(moved.getDate() + days);
  return formatDate(moved);
}

function oneYearBefore(date: string): string {
  const moved = parseLocalDate(date);
  moved.setFullYear(moved.getFullYear() - 1);
  return formatDate(moved);
}

/** The day the account was opened, or null when unknown */
export function getOpeningDate({ createdAt }: Pick<WealthsimpleAccountBase, 'createdAt'>): string | null {
  return /^\d{4}-\d{2}-\d{2}/.exec(createdAt ?? '')?.[0] ?? null;
}

/** Where a first sync starts: the opening date, or a year ago when unknown */
export function getFirstSyncDate(account: Pick<WealthsimpleAccountBase, 'createdAt'>): string {
  return getOpeningDate(account) ?? oneYearBefore(getTodayLocal());
}

/**
 * Daily closing balances from transactions, one for every day of the range.
 *
 * @param transactions - Dates and signed amounts, in any order
 * @param startingBalance - Balance before the first day
 */
export function buildDailyBalances(
  transactions: BalancePoint[],
  fromDate: string,
  toDate: string,
  startingBalance = 0,
): BalancePoint[] {
  const totals = new Map<string, number>();
  transactions.forEach(({ date, amount }) => totals.set(date, (totals.get(date) ?? 0) + (amount ?? 0)));

  const balances: BalancePoint[] = [];
  let balance = startingBalance;
  for (let date = fromDate; date <= toDate; date = addDays(date, 1)) {
    balance += totals.get(date) ?? 0;
    balances.push({ date, amount: round(balance) });
  }
  return balances;
}

/**
 * Balances from the checkpoint to today. The checkpoint's own day keeps its
 * amount, which already includes that day's transactions, and today gets the
 * balance Wealthsimple reports.
 */
export function buildBalancesFromCheckpoint(
  transactions: BalancePoint[],
  checkpoint: BalanceCheckpoint,
  today: string,
  currentBalance: number,
): BalancePoint[] {
  const current = { date: today, amount: currentBalance };
  if (checkpoint.date >= today) return [current];
  return [
    { date: checkpoint.date, amount: round(checkpoint.amount) },
    ...buildDailyBalances(transactions, addDays(checkpoint.date, 1), addDays(today, -1), checkpoint.amount),
    current,
  ];
}

/**
 * The checkpoint after a first sync that rebuilt the history: the balance at
 * the start of the lookback, so days whose transactions can still change are
 * built again. Null when the history does not reach that day.
 */
export function pickCheckpoint(
  balances: BalancePoint[],
  today: string,
  lookbackDays: number,
  openingDate: string | null,
): BalanceCheckpoint | null {
  const lookbackStart = addDays(today, -lookbackDays);
  const date = openingDate && openingDate > lookbackStart ? openingDate : lookbackStart;
  return balances.find((point) => point.date === date) ?? null;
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
