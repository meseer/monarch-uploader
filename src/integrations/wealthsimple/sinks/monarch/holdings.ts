/**
 * Wealthsimple positions and cash as Monarch holdings.
 *
 * Cash is requested on its own, because only managed accounts list it among the
 * positions, and is synced as a holding of its currency.
 */

import { readOnce } from '../../../../core/readCache';
import { debugLog } from '../../../../core/utils';
import monarchApi from '../../../../api/monarch';
import accountService from '../../../../services/common/accountService';
import { MONARCH_CASH_SECURITY_IDS } from '../../../../services/common/holdingsSync';
import { showMonarchSecuritySelector } from '../../../../ui/components/securitySelector';
import type { HoldingsSyncHooks, PartialPositions } from '../../../types';
import { isManagedType } from '../../accountTypes';
import wealthsimpleApi from '../../source/api';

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

const SECURITY_TYPES: Record<string, string> = {
  EQUITY: 'equity',
  OPTION: 'option',
  BOND: 'bond',
  EXCHANGE_TRADED_FUND: 'etf',
  MUTUAL_FUND: 'mutualFund',
  CURRENCY: 'cash',
};

const toNumber = (value: unknown): number => parseFloat(String(value)) || 0;

/** The currency of a cash position, or null for anything else */
function getCurrency({ security }: WealthsimplePosition): Currency | null {
  const known = CURRENCIES[security?.id ?? ''];
  if (known) return known;
  const symbol = security?.securityType === 'CURRENCY' ? security.stock?.symbol : undefined;
  return symbol === 'CAD' || symbol === 'USD' ? symbol : null;
}

function getSymbol({ security }: WealthsimplePosition): string | null {
  if (security?.securityType === 'OPTION' && security.optionDetails?.osiSymbol) {
    return security.optionDetails.osiSymbol.replace(/\s/g, '');
  }
  return security?.stock?.symbol || null;
}

/** Cash keeps the `cash-cad` and `cash-usd` keys of mappings saved by older versions */
function getKey(position: WealthsimplePosition): string | undefined {
  const currency = getCurrency(position);
  return currency ? `cash-${currency.toLowerCase()}` : position.security?.id;
}

function getDisplaySymbol(position: WealthsimplePosition): string | null {
  const currency = getCurrency(position);
  return currency ? `CUR:${currency}` : getSymbol(position);
}

/** Monarch lists a coin as `{symbol}-USD` */
async function findCryptoSecurity(symbol: string | null): Promise<string | null> {
  const ticker = `${symbol}-USD`;
  try {
    const results = (await monarchApi.searchSecurities(ticker, { limit: 5 })) as Array<{ id: string; ticker: string }>;
    return results.find((security) => security.ticker === ticker)?.id ?? null;
  } catch (error) {
    debugLog(`Could not search Monarch for ${ticker}:`, error);
    return null;
  }
}

function askForSecurity(position: WealthsimplePosition): Promise<string | null> {
  const { security } = position;
  const name =
    position.name || security?.stock?.name || security?.optionDetails?.osiSymbol || security?.id || 'Unknown';
  return new Promise((resolve, reject) => {
    showMonarchSecuritySelector(
      {
        security: { symbol: getSymbol(position) ?? undefined, name },
        openQuantity: Math.abs(toNumber(position.quantity)),
        currentMarketValue: toNumber(position.totalValue?.amount),
        currentPrice: toNumber(security?.quoteV2?.price),
      } as Parameters<typeof showMonarchSecuritySelector>[0],
      (selected) => resolve((selected as { id: string } | null)?.id ?? null),
      { sourceLabel: 'Wealthsimple' },
    ).catch(reject);
  });
}

/** The Monarch security of a position: known, found or picked; null when the user cancels */
async function resolveSecurityMapping(accountId: string, position: WealthsimplePosition): Promise<string | null> {
  const currency = getCurrency(position);
  if (currency) return MONARCH_CASH_SECURITY_IDS[currency];

  const key = getKey(position);
  if (!key) throw new Error('Position has no security ID');
  const mapped = accountService.getHoldingMapping('wealthsimple', accountId, key) as { securityId?: string } | null;
  if (mapped?.securityId) return mapped.securityId;

  if (position.security?.securityType?.toUpperCase() === 'CRYPTOCURRENCY') {
    const symbol = getSymbol(position);
    const securityId = await findCryptoSecurity(symbol);
    if (securityId) {
      accountService.saveHoldingMapping('wealthsimple', accountId, key, { securityId, symbol });
      return securityId;
    }
  }
  return askForSecurity(position);
}

export const holdingsHooks: HoldingsSyncHooks = {
  getPositionKey: (position) => getKey(position as WealthsimplePosition),
  getDisplaySymbol: (position) => getDisplaySymbol(position as WealthsimplePosition),
  // Short positions are uploaded as positive. A cash holding starts at zero,
  // because its balance, set right after, may be negative.
  getQuantity: (position) => ('cashBalance' in position ? 0 : Math.abs(toNumber(position.quantity))),
  buildHoldingUpdate(position) {
    const { cashBalance, quantity, averagePrice, security } = position as WealthsimplePosition;
    if (cashBalance !== undefined) return { quantity: cashBalance, costBasis: 1, securityType: 'cash' };
    return {
      quantity: Math.abs(toNumber(quantity)),
      costBasis: toNumber(averagePrice?.amount),
      ...(security?.securityType ? { securityType: SECURITY_TYPES[security.securityType] ?? 'equity' } : {}),
    };
  },
  resolveSecurityMapping: (accountId, position) => resolveSecurityMapping(accountId, position as WealthsimplePosition),
  getTickerForAutoRepair: (position) => getSymbol(position as WealthsimplePosition),
};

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
