/**
 * Tests for the currency tag rule
 */

import { getForeignCurrencyTag } from '../../src/core/currency';

describe('getForeignCurrencyTag', () => {
  test.each([
    ['USD', 'USD'],
    [' usd ', 'USD'],
    ['EUR', 'EUR'],
    ['CAD', null],
    ['cad', null],
    ['', null],
    [null, null],
    [undefined, null],
  ])('resolves %j to %j', (currency, expected) => {
    expect(getForeignCurrencyTag(currency)).toBe(expected);
  });
});
