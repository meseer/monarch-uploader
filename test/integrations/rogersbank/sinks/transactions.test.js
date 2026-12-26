/**
 * Tests for the Rogers Bank → Monarch transaction mapping
 *
 * The `rb-tx:` IDs are stored in Monarch notes and in the dedup list, so the
 * expected IDs below are the ones the legacy integration produced for the same
 * activities. They must never change.
 */

import {
  processRogersTransactions,
  getBankCategory,
  getSettledDedupKey,
  getPendingIdFields,
  getSettledAmount,
  buildTransactionNotes,
  buildSettledNotes,
} from '../../../../src/integrations/rogersbank/sinks/monarch/transactions';
import { separateActivities } from '../../../../src/integrations/rogersbank/source/transactions';
import { generatePendingTransactionId } from '../../../../src/services/common/pendingReconciliation';

vi.mock('../../../../src/core/utils', async (importOriginal) => ({
  ...(await importOriginal()),
  debugLog: vi.fn(),
}));

vi.mock('../../../../src/mappers/merchant', () => ({
  applyMerchantMapping: vi.fn((name) => (name ? `Mapped ${name}` : '')),
}));

const hashOf = (tx) => generatePendingTransactionId('rb-tx', getPendingIdFields(tx));

describe('pending transaction IDs', () => {
  test.each([
    [
      'a domestic purchase',
      {
        date: '2026-01-15',
        amount: { value: '45.67', currency: 'CAD' },
        merchant: { name: 'EXAMPLE COFFEE SHOP TORONTO ON', categoryCode: '5814' },
        cardNumber: '************1111',
      },
      'rb-tx:70f8e1c87f04554e',
    ],
    [
      'a foreign purchase, keyed by its foreign amount',
      {
        date: '2026-01-16',
        amount: { value: '136.20', currency: 'CAD' },
        foreign: { originalAmount: { value: '99.77', currency: 'USD' } },
        merchant: { name: 'EXAMPLE STORE', categoryCode: '5311' },
        cardNumber: '************2222',
      },
      'rb-tx:d0d5b302a8b9f187',
    ],
    ['an activity with no fields', {}, 'rb-tx:1867f76f89b18a0f'],
    [
      'a numeric amount and no category or card',
      {
        date: '2026-02-01',
        amount: { value: 12, currency: 'CAD' },
        merchant: { name: 'SHORT' },
      },
      'rb-tx:81c02e375091fa51',
    ],
  ])('match the legacy ID for %s', async (_label, tx, expected) => {
    await expect(hashOf(tx)).resolves.toBe(expected);
  });

  test('match the legacy ID for a pending activity, after its date moves to local time', async () => {
    const { pending } = separateActivities([
      {
        date: '2026-02-20',
        activityId: btoa('DT|2026-02-20T01:30:00-05:00'),
        amount: { value: '10.00', currency: 'CAD' },
        merchant: { name: 'LATE NIGHT', categoryCode: '5812' },
        cardNumber: '************1111',
        activityStatus: 'PENDING',
      },
    ]);

    expect(pending[0].date).toBe('2026-02-19');
    await expect(hashOf(pending[0])).resolves.toBe('rb-tx:7b0e7c8fea715a1d');
  });

  test('ignore the merchant name past 20 characters and the cardholder name', () => {
    const base = {
      date: '2026-01-15',
      amount: { value: '1.00', currency: 'CAD' },
      merchant: { name: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' },
    };

    expect(getPendingIdFields({ ...base, name: { nameOnCard: 'JANE DOE' } })).toEqual(
      getPendingIdFields({ ...base, merchant: { name: 'ABCDEFGHIJKLMNOPQRST-settled' } }),
    );
  });

  test('use the CAD amount when the foreign amount is empty', () => {
    expect(
      getPendingIdFields({ amount: { value: '5', currency: 'CAD' }, foreign: { originalAmount: { value: '' } } }),
    ).toEqual(['', '5', 'CAD', '', '', '']);
  });

  test('use empty fields for a foreign amount with no currency', () => {
    expect(getPendingIdFields({ foreign: { originalAmount: { value: '7' } } })).toEqual(['', '7', '', '', '', '']);
  });
});

describe('processRogersTransactions', () => {
  const purchase = {
    date: '2026-01-15',
    referenceNumber: 'REF1',
    activityType: 'TRANS',
    activityClassification: 'PURCHASE',
    amount: { value: '45.67', currency: 'CAD' },
    merchant: { name: 'EXAMPLE SHOP', categoryDescription: 'Restaurants', category: 'DINING' },
    txHashId: 'rb-tx:hash1',
    cardholderOwner: 'Owner',
    cardholderTag: 'Tag',
    cardholderOwnerUserId: 'user-1',
  };

  test('normalizes settled activities for Monarch: negated amount and mapped merchant', () => {
    const { settled, pending } = processRogersTransactions([purchase], []);

    expect(pending).toEqual([]);
    expect(settled).toEqual([
      {
        date: '2026-01-15',
        merchant: 'Mapped EXAMPLE SHOP',
        originalStatement: 'EXAMPLE SHOP',
        amount: -45.67,
        referenceNumber: 'REF1',
        isPending: false,
        pendingId: null,
        txHashId: 'rb-tx:hash1',
        autoCategory: null,
        bankCategory: 'Restaurants',
        activityType: 'TRANS',
        activityClassification: 'PURCHASE',
        foreign: null,
        tags: [],
        cardholderOwner: 'Owner',
        cardholderTag: 'Tag',
        cardholderOwnerUserId: 'user-1',
      },
    ]);
  });

  test('tags settled and pending foreign purchases with their currency', () => {
    const foreign = { originalAmount: { value: '30.00', currency: 'USD' } };
    const { settled, pending } = processRogersTransactions([{ ...purchase, foreign }], [{ ...purchase, foreign }]);

    expect(settled[0].tags).toEqual(['USD']);
    expect(pending[0].tags).toEqual(['USD']);
  });

  test('marks pending activities with their generated ID', () => {
    const { pending } = processRogersTransactions([], [{ amount: { value: '-20' }, generatedId: 'rb-tx:p1' }]);

    expect(pending[0]).toEqual(
      expect.objectContaining({
        isPending: true,
        pendingId: 'rb-tx:p1',
        amount: 20,
        date: '',
        merchant: '',
        referenceNumber: '',
        txHashId: null,
      }),
    );
  });

  test('leaves the pending ID empty when none was generated', () => {
    expect(processRogersTransactions([], [{}]).pending[0].pendingId).toBeNull();
  });

  test('drops pending activities when the account excludes them', () => {
    expect(processRogersTransactions([], [{ generatedId: 'rb-tx:p1' }], { includePending: false }).pending).toEqual([]);
  });

  test.each([
    ['a fee', { activityClassification: 'FEES' }, 'Financial Fees'],
    ['a cash advance', { activityClassification: 'CASH', activityCategory: 'CASH' }, 'Cash & ATM'],
    ['a cash-classified purchase', { activityClassification: 'CASH', activityCategory: 'PURCHASE' }, null],
  ])('categorizes %s without asking', (_label, fields, expected) => {
    expect(processRogersTransactions([{ ...purchase, ...fields }], []).settled[0].autoCategory).toBe(expected);
  });
});

describe('getBankCategory', () => {
  test('prefers the description, then the category, then Uncategorized', () => {
    expect(getBankCategory({ merchant: { categoryDescription: 'Groceries', category: 'FOOD' } })).toBe('Groceries');
    expect(getBankCategory({ merchant: { category: 'FOOD' } })).toBe('FOOD');
    expect(getBankCategory({})).toBe('Uncategorized');
  });
});

describe('getSettledDedupKey', () => {
  test('uses the reference number, falling back to the hash', () => {
    expect(getSettledDedupKey({ referenceNumber: 'REF1', txHashId: 'rb-tx:h' })).toBe('REF1');
    expect(getSettledDedupKey({ referenceNumber: '', txHashId: 'rb-tx:h' })).toBe('rb-tx:h');
  });

  test('suffixes fees, which share the reference number of their purchase', () => {
    expect(getSettledDedupKey({ referenceNumber: 'REF1', activityClassification: 'FEES' })).toBe('REF1:fee');
  });

  test('returns an empty key when there is nothing to key on', () => {
    expect(getSettledDedupKey({ activityClassification: 'FEES' })).toBe('');
  });
});

describe('getSettledAmount', () => {
  test('negates the Rogers amount', () => {
    expect(getSettledAmount({ amount: { value: '12.34' } })).toBe(-12.34);
    expect(getSettledAmount({ amount: { value: '-5' } })).toBe(5);
    expect(getSettledAmount({})).toBe(-0);
  });
});

describe('buildTransactionNotes', () => {
  const foreign = {
    originalAmount: { value: '99.77', currency: 'USD' },
    conversionMarkupRate: 1.3989,
    conversionRate: 1.3622,
    exchangeFee: { value: '3.67' },
  };

  test('adds the activity type and reference number when the account stores details', () => {
    const notes = buildTransactionNotes(
      { isPending: false, activityType: 'TRANS', referenceNumber: 'REF1' },
      { storeTransactionDetailsInNotes: true },
    );

    expect(notes).toBe('TRANS / REF1');
  });

  test('adds no empty details line', () => {
    expect(buildTransactionNotes({ isPending: false }, { storeTransactionDetailsInNotes: true })).toBe('');
    expect(buildTransactionNotes({ isPending: false, activityType: 'TRANS', referenceNumber: 'REF1' })).toBe('');
  });

  test('adds the foreign amount, the rate including the markup and the fee to a settled row', () => {
    expect(buildTransactionNotes({ isPending: false, foreign })).toBe('99.77 USD @ 1.3989\nExchange fee: 3.67 CAD');
  });

  test('falls back to the base rate, given as a number or as a parsed value', () => {
    expect(
      buildTransactionNotes({
        isPending: false,
        foreign: { originalAmount: { value: '10' }, conversionRate: { parsedValue: 1.5 } },
      }),
    ).toBe('10  @ 1.5');
    expect(
      buildTransactionNotes({ isPending: false, foreign: { originalAmount: { value: '10', currency: 'EUR' } } }),
    ).toBe('10 EUR @ N/A');
  });

  test('marks the rate of a pending foreign purchase as pending, then adds the ID', () => {
    const notes = buildTransactionNotes(
      { isPending: true, pendingId: 'rb-tx:abc', foreign, activityType: 'TRANS', referenceNumber: 'REF1' },
      { storeTransactionDetailsInNotes: true },
    );

    expect(notes).toBe('99.77 USD @ pending\nrb-tx:abc');
  });

  test('leaves the currency blank on a pending foreign purchase without one', () => {
    expect(buildTransactionNotes({ isPending: true, foreign: { originalAmount: { value: '5' } } })).toBe(
      '5  @ pending',
    );
  });

  test('works without options', () => {
    expect(buildTransactionNotes({ isPending: true, pendingId: 'rb-tx:abc' })).toBe('rb-tx:abc');
  });
});

describe('buildSettledNotes', () => {
  test("replaces the pending rate with the settled foreign exchange details, above the user's notes", () => {
    const settledTx = {
      foreign: {
        originalAmount: { value: '99.77', currency: 'USD' },
        conversionRate: 1.3622,
        exchangeFee: { value: '3.67', currency: 'CAD' },
      },
    };

    expect(buildSettledNotes(settledTx, '99.77 USD @ pending\n\nlunch with team')).toBe(
      '99.77 USD @ 1.3622\nExchange fee: 3.67 CAD\nlunch with team',
    );
  });

  test('only tidies the notes of a domestic purchase', () => {
    expect(buildSettledNotes({}, '\nmy note\n\n\nsecond\n')).toBe('my note\nsecond');
    expect(buildSettledNotes({}, '')).toBe('');
  });
});
