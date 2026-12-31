/**
 * Rows of Wealthsimple's positions, cash included
 *
 * @module integrations/wealthsimple/source/positionRows
 */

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
