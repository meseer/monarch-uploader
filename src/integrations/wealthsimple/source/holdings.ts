/**
 * Positions and cash of a Wealthsimple account.
 *
 * Cash is requested on its own, because only managed accounts list it among the
 * positions.
 *
 * @module integrations/wealthsimple/source/holdings
 */

import { readOnce } from '../../../core/readCache';
import type { PartialPositions } from '../../types';
import { isManagedType } from '../accountTypes';
import wealthsimpleApi from './api';

type Currency = 'CAD' | 'USD';

export interface WealthsimplePosition {
  security?: {
    id?: string;
    securityType?: string;
    currency?: string;
    stock?: { symbol?: string; name?: string; primaryExchange?: string };
    optionDetails?: { osiSymbol?: string };
    quoteV2?: { price?: number | string };
  };
  quantity?: string | number;
  positionDirection?: string;
  averagePrice?: { amount?: string | number; currency?: string };
  totalValue?: { amount?: string | number; currency?: string };
  name?: string;
  /** Set on the cash balances, which can be negative */
  cashBalance?: number;
}

const CURRENCIES: Record<string, Currency> = { 'sec-c-cad': 'CAD', 'sec-c-usd': 'USD' };

/** The currency of a cash position, or null for anything else */
export function getCurrency({ security }: WealthsimplePosition): Currency | null {
  const known = CURRENCIES[security?.id ?? ''];
  if (known) return known;
  const symbol = security?.securityType === 'CURRENCY' ? security.stock?.symbol : undefined;
  return symbol === 'CAD' || symbol === 'USD' ? symbol : null;
}

async function loadCash(accountId: string): Promise<WealthsimplePosition[]> {
  const balances = (await wealthsimpleApi.fetchAccountsWithBalance([accountId]))[accountId];
  const toPosition = (id: string, cashBalance: number | null | undefined): WealthsimplePosition[] =>
    typeof cashBalance === 'number' ? [{ security: { id, securityType: 'CURRENCY' }, cashBalance }] : [];
  return [...toPosition('sec-c-cad', balances?.cad), ...toPosition('sec-c-usd', balances?.usd)];
}

function loadPositions(accountId: string, accountType: string | undefined): Promise<WealthsimplePosition[]> {
  return (
    isManagedType(accountType)
      ? wealthsimpleApi.fetchAccountCurrentFinancialPositions(accountId)
      : wealthsimpleApi.fetchIdentityPositions(accountId)
  ) as Promise<WealthsimplePosition[]>;
}

async function fetchPositionsUncached(
  accountId: string,
  accountType: string | undefined,
): Promise<Record<string, unknown>[] | PartialPositions> {
  const [positions, cash] = await Promise.allSettled([loadPositions(accountId, accountType), loadCash(accountId)]);
  const failures = Object.entries({ Positions: positions, Cash: cash }).flatMap(([name, result]) =>
    result.status === 'rejected' ? [`${name}: ${(result.reason as Error).message}`] : [],
  );

  const cashPositions = cash.status === 'fulfilled' ? cash.value : [];
  const cashCurrencies = new Set(cashPositions.map(getCurrency));
  const listed = positions.status === 'fulfilled' ? positions.value : [];
  const others = listed.filter((position) => !cashCurrencies.has(getCurrency(position)));
  const all = [...others, ...cashPositions] as unknown as Record<string, unknown>[];

  if (failures.length === 0 && listed.length > 0) return all;
  return { positions: all, ...(failures.length > 0 ? { error: failures.join('; ') } : {}) };
}

/**
 * Positions and cash of an account. When one of the two cannot be loaded, the
 * other still syncs. An empty position list is not proof that everything was
 * sold, so it removes no holdings either. Complete results are shared within a
 * sync; partial failures are retried by later callers.
 */
export function fetchPositions(
  accountId: string,
  accountType: string | undefined,
): Promise<Record<string, unknown>[] | PartialPositions> {
  return readOnce(
    `wealthsimple-positions:${accountId}`,
    () => fetchPositionsUncached(accountId, accountType),
    (result) => Array.isArray(result) || !result.error,
  );
}
