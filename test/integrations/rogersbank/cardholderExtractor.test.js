/**
 * Tests for the Rogers Bank cardholder extractor
 *
 * Fixtures mirror real Rogers Bank activity payloads, which carry
 * `name.nameOnCard` and a masked `cardNumber` on both PENDING and APPROVED
 * transactions.
 */

import {
  extractRogersCardholder,
  extractCardLast4,
} from '../../../src/integrations/rogersbank/source/cardholderExtractor';

describe('extractCardLast4', () => {
  it('extracts the last 4 digits from a masked card number', () => {
    expect(extractCardLast4('************1234')).toBe('1234');
  });

  it('handles an unmasked card number', () => {
    expect(extractCardLast4('4500000000001234')).toBe('1234');
  });

  it('handles a card number with separators', () => {
    expect(extractCardLast4('**** **** **** 1234')).toBe('1234');
  });

  it('returns the available digits when fewer than four are present', () => {
    expect(extractCardLast4('***84')).toBe('84');
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['empty string', ''],
    ['fully masked with no digits', '****************'],
    ['a number instead of a string', 1234],
  ])('returns null for %s', (_label, value) => {
    expect(extractCardLast4(value)).toBeNull();
  });
});

describe('extractRogersCardholder', () => {
  it('extracts name and card last 4 from a PENDING activity', () => {
    const tx = {
      date: '2026-09-04',
      amount: { value: '26.94', currency: 'CAD' },
      activityStatus: 'PENDING',
      name: { nameOnCard: 'JANE DOE' },
      cardNumber: '************1234',
    };

    expect(extractRogersCardholder(tx)).toEqual({
      name: 'JANE DOE',
      cardLast4: '1234',
    });
  });

  it('extracts name and card last 4 from an APPROVED activity', () => {
    const tx = {
      date: '2026-09-03',
      amount: { value: '37.08', currency: 'CAD' },
      activityStatus: 'APPROVED',
      referenceNumber: '12305016246000016535079',
      name: { nameOnCard: 'JANE DOE' },
      cardNumber: '************1234',
    };

    expect(extractRogersCardholder(tx)).toEqual({
      name: 'JANE DOE',
      cardLast4: '1234',
    });
  });

  it('trims surrounding whitespace from the name', () => {
    const tx = { name: { nameOnCard: '  JANE DOE  ' }, cardNumber: '************1234' };

    expect(extractRogersCardholder(tx).name).toBe('JANE DOE');
  });

  it('returns a null cardLast4 when cardNumber is missing', () => {
    const tx = { name: { nameOnCard: 'JANE DOE' } };

    expect(extractRogersCardholder(tx)).toEqual({ name: 'JANE DOE', cardLast4: null });
  });

  it('distinguishes two cardholders on the same account', () => {
    const first = extractRogersCardholder({
      name: { nameOnCard: 'JANE DOE' },
      cardNumber: '************1234',
    });
    const second = extractRogersCardholder({
      name: { nameOnCard: 'LIUBOV MONSAR' },
      cardNumber: '************2142',
    });

    expect(first).toEqual({ name: 'JANE DOE', cardLast4: '1234' });
    expect(second).toEqual({ name: 'LIUBOV MONSAR', cardLast4: '2142' });
  });

  it.each([
    ['no name object', { cardNumber: '************1234' }],
    ['an empty name object', { name: {}, cardNumber: '************1234' }],
    ['a null nameOnCard', { name: { nameOnCard: null } }],
    ['an empty nameOnCard', { name: { nameOnCard: '' } }],
    ['a whitespace-only nameOnCard', { name: { nameOnCard: '   ' } }],
    ['a non-string nameOnCard', { name: { nameOnCard: 12345 } }],
    ['an empty transaction', {}],
  ])('returns null for a transaction with %s', (_label, tx) => {
    expect(extractRogersCardholder(tx)).toBeNull();
  });

  it('returns null for a null transaction', () => {
    expect(extractRogersCardholder(null)).toBeNull();
  });
});
