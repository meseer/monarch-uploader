/**
 * Holdings
 *
 * Everything an account holds today, in one shape for all institutions. Cash is
 * a holding of its currency, so an account can have several currencies.
 */

import { debugLog, getTodayLocal } from '../../core/utils';
import {
  toDecimal,
  toWords,
  withoutGaps,
  type Decimal,
  type Holdings,
  type Position,
  type Security,
} from './bankFacts';

/** What an institution says about one holding. What it does not say is left out. */
export interface ListedPosition {
  type?: Security['type'];
  /** The institution's own id for the security */
  id?: unknown;
  symbol?: unknown;
  name?: unknown;
  market?: unknown;
  /** Minus for what was sold short */
  quantity: unknown;
  /** Of the security, and of the two amounts */
  currency?: string;
  /** What one of it cost on average */
  averageCost?: unknown;
  /** What all of it is worth now */
  value?: unknown;
}

/** @returns null for a row without a quantity or without anything that tells what it is */
export function toPosition({ type = 'other', currency, ...listed }: ListedPosition): Position | null {
  const quantity = toDecimal(listed.quantity);
  const id = toWords(listed.id);
  const symbol = toWords(listed.symbol);
  const name = toWords(listed.name);
  if (!quantity || !(id || symbol || name)) return null;
  const toMoney = (value: unknown) => {
    const amount = toDecimal(value);
    return amount && currency ? { amount, currency } : undefined;
  };
  return withoutGaps({
    security: withoutGaps({ type, id, symbol, name, market: toWords(listed.market), currency }),
    quantity,
    averageCost: toMoney(listed.averageCost),
    value: toMoney(listed.value),
  });
}

export function cashPosition(currency: string, amount: Decimal): Position {
  return { security: { type: 'cash', symbol: currency, currency }, quantity: amount, value: { amount, currency } };
}

/**
 * Fistful takes the list as everything there is, so nothing is sent unless all of it could be read
 * @param load - Gives null when the list is not whole
 */
export async function readHoldings(load: () => Promise<Array<Position | null> | null>): Promise<Holdings | undefined> {
  try {
    const positions = await load();
    if (!positions) return undefined;
    const whole = positions.filter((position) => position !== null);
    if (whole.length < positions.length) {
      debugLog('Holdings left out: a position has no quantity or no security.');
      return undefined;
    }
    return { what: 'holdings', date: getTodayLocal(), positions: whole.filter(({ quantity }) => quantity !== '0') };
  } catch (error) {
    // The transactions are worth sending without them
    debugLog('Holdings unavailable:', (error as Error).message);
    return undefined;
  }
}
