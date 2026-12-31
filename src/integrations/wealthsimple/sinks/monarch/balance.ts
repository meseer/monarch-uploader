/**
 * Wealthsimple balance history.
 *
 * Most accounts have one at Wealthsimple. Credit cards and lines of credit do
 * not: theirs is rebuilt from transactions, starting at a balance checkpoint.
 */

import { getTodayLocal } from '../../../../core/utils';
import type { BalanceCheckpoint } from '../../../../types/monarch';
import type { WealthsimpleAccountBase } from '../../types';
import { addDays, type BalancePoint, getOpeningDate, oneYearBefore } from '../../source/balanceHistory';

const round = (amount: number): number => Math.round(amount * 100) / 100;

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
