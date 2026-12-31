/**
 * Reads TD WebBroker positions.
 *
 * Discovery had no position to look at (plan Q2), so fields are read from
 * several likely names.
 *
 * @module integrations/tdwebbroker/source/positions
 */

import { debugLog } from '../../../core/utils';

/** A position normalized for the holdings orchestrator. */
export interface TdPosition extends Record<string, unknown> {
  kind: 'security' | 'cash';
  /** Mapping key: TD security number (or symbol), or `cash-cad` / `cash-usd` */
  key: string;
  symbol: string;
  quantity: number;
  /** Average cost per unit, when known */
  averageCost: number | null;
  currency: string;
  /** Shape the security selector reads */
  security: { symbol: string; description: string; listingMarket: string };
}

/** First finite number among the values. */
function firstNumber(...values: unknown[]): number | null {
  for (const value of values) {
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    if (typeof n === 'number' && Number.isFinite(n)) return n;
  }
  return null;
}

/** A loosely typed record: position fields were not observed yet. */
type Loose = Record<string, unknown>;

/** Nested object, or an empty one. */
function nested(value: unknown): Loose {
  return value && typeof value === 'object' ? (value as Loose) : {};
}

/** First non-empty string among the values. */
function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/**
 * Normalize one TD position record.
 *
 * @param record - Raw record from the positions endpoint
 * @param currency - Account currency
 * @returns The position, or null when it has no key or quantity
 */
export function normalizePosition(record: Loose, currency: string): TdPosition | null {
  const security = nested(record.security ?? record.securityInfo ?? record.instrument);
  const symbolObj = nested(record.symbol);
  const quote = nested(record.quote);
  const symbol = firstString(
    symbolObj.tickerSymbol,
    symbolObj.formattedSymbol,
    record.symbol,
    record.displayTicker,
    record.ticker,
    security.symbol,
    security.displayTicker,
    security.ticker,
  ).toUpperCase();
  const key =
    firstString(record.securityId, record.securityNumber, security.securityNumber, record.cusip, security.cusip) ||
    symbol;
  const quantity = firstNumber(record.quantity, nested(record.position).quantity, record.openQuantity);
  if (!key || quantity === null) return null;

  const description = firstString(
    quote.desc,
    record.name,
    record.description,
    record.securityDescription,
    security.description,
    security.name,
  );
  const listingMarket = firstString(
    symbolObj.market,
    record.market,
    record.exchange,
    security.market,
    security.exchange,
  );
  if (!symbol) {
    debugLog(
      '[TD WebBroker] Position missing symbol; record keys:',
      Object.keys(record),
      'security keys:',
      Object.keys(security),
    );
  }

  const bookValue = firstNumber(record.bookValue, record.totalBookValue, nested(record.bookValue).amount);
  const averageCost =
    firstNumber(record.averageCostPerUnit, record.averageCost, record.averagePrice, record.bookValuePerUnit) ??
    (bookValue !== null && quantity !== 0 ? bookValue / quantity : null);
  return {
    kind: 'security',
    key,
    symbol,
    quantity,
    averageCost,
    currency,
    security: { symbol, description, listingMarket },
  };
}
