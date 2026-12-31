/**
 * Wealthsimple positions and cash as Monarch holdings.
 *
 * Cash is requested on its own, because only managed accounts list it among the
 * positions, and is synced as a holding of its currency.
 */

import { debugLog } from '../../../../core/utils';
import monarchApi from '../../../../api/monarch';
import accountService from '../../../../services/common/accountService';
import { MONARCH_CASH_SECURITY_IDS } from '../../../../services/common/holdingsSync';
import { showMonarchSecuritySelector } from '../../../../ui/components/securitySelector';
import type { HoldingsSyncHooks } from '../../../types';
import { getCurrency, type WealthsimplePosition } from '../../source/positionRows';

const SECURITY_TYPES: Record<string, string> = {
  EQUITY: 'equity',
  OPTION: 'option',
  BOND: 'bond',
  EXCHANGE_TRADED_FUND: 'etf',
  MUTUAL_FUND: 'mutualFund',
  CURRENCY: 'cash',
};

const toNumber = (value: unknown): number => parseFloat(String(value)) || 0;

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
