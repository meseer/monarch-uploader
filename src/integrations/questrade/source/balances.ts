/**
 * What Questrade's answer about balances says
 *
 * @module integrations/questrade/source/balances
 */

import { SourceNoDataError } from '../../../core/sourceErrors';
import { debugLog } from '../../../core/utils';
import type { QuestradeBalances, QuestradeMoney } from './types';

/** Everything in the account, in CAD */
export function readTotal(body: QuestradeBalances | null): number {
  const amount = body?.totalEquity?.combined?.find((entry) => entry.currencyCode === 'CAD')?.amount;
  const total = Number(amount ?? NaN);
  if (!Number.isFinite(total)) throw new SourceNoDataError('Questrade returned no CAD balance for the account');
  return total;
}

/** The cash of each currency on its own */
export function readCash(body: QuestradeBalances | null): QuestradeMoney[] {
  const lists = Object.entries(body?.cash ?? {}).filter(([name, list]) => name !== 'combined' && Array.isArray(list));
  if (lists.length !== 1) {
    debugLog('[Questrade] No cash by currency. Keys:', Object.keys(body ?? {}), Object.keys(body?.cash ?? {}));
    throw new SourceNoDataError('Questrade returned no cash by currency');
  }
  return lists[0][1] as QuestradeMoney[];
}
