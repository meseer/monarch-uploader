/**
 * Days, and the balances on them
 *
 * @module integrations/wealthsimple/source/dates
 */

import { formatDate, getTodayLocal, parseLocalDate } from '../../../core/utils';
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

/** Where a first sync starts: the opening date, or a year ago when unknown */
export function getFirstSyncDate(account: Pick<WealthsimpleAccountBase, 'createdAt'>): string {
  return getOpeningDate(account) ?? oneYearBefore(getTodayLocal());
}
