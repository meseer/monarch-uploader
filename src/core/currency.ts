/**
 * Currency Tag Utilities
 *
 * Monarch has no per-transaction currency, so foreign transactions are tagged
 * with their ISO currency code to keep them filterable. This module owns the
 * rule for when that tag applies.
 *
 * @module core/currency
 */

/** Currency Monarch accounts are assumed to be in; never tagged */
const HOME_CURRENCY = 'CAD';

/**
 * Resolve the currency tag for a transaction.
 *
 * @param currency - ISO currency code reported by the institution
 * @returns Uppercase currency code, or null for CAD or when unknown
 */
export function getForeignCurrencyTag(currency: string | null | undefined): string | null {
  const code = (currency || '').trim().toUpperCase();
  return code && code !== HOME_CURRENCY ? code : null;
}
