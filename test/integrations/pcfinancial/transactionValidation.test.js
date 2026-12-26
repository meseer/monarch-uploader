import {
  extractPostedDate,
  validateTransaction,
} from '../../../src/integrations/pcfinancial/source/transactionValidation';

const accountId = 's1d-2fa3128fa6544bd68806c3686d24a53a';

const raw = (extra = {}) => ({
  accountId,
  transactionId: 'per-request-id',
  pcbTransactionNumber: 'tx-1',
  postedDate: '2026-11-30',
  debitCredit: 'DEBIT',
  currencyCode: 'CAD',
  merchantName: 'NO FRILLS',
  description: 'NO FRILLS #123',
  signedFinalAmount: 73.32,
  ...extra,
});

describe('extractPostedDate', () => {
  it('accepts YYYY-MM-DD and the date part of an ISO timestamp', () => {
    expect(extractPostedDate('2026-11-30')).toBe('2026-11-30');
    expect(extractPostedDate(' 2026-11-30T00:00:00.000Z ')).toBe('2026-11-30');
  });

  it('rejects missing, malformed, and impossible dates', () => {
    expect(extractPostedDate(undefined)).toBeNull();
    expect(extractPostedDate(20261130)).toBeNull();
    expect(extractPostedDate('30/11/2026')).toBeNull();
    expect(extractPostedDate('2026-02-30')).toBeNull();
    expect(extractPostedDate('2026-13-01')).toBeNull();
  });
});

describe('validateTransaction', () => {
  it('accepts DEBIT with a positive amount (PC Financial purchase convention)', () => {
    const result = validateTransaction(raw(), accountId);
    expect(result.invalid).toBeUndefined();
    expect(result.transaction).toMatchObject({
      transactionId: 'tx-1',
      postedDate: '2026-11-30',
      debitCredit: 'DEBIT',
      signedFinalAmount: 73.32,
    });
  });

  it('uses the stable pcbTransactionNumber, not the per-request transactionId', () => {
    const first = validateTransaction(raw({ transactionId: 'run-1' }), accountId).transaction;
    const second = validateTransaction(raw({ transactionId: 'run-2' }), accountId).transaction;
    expect(first.transactionId).toBe('tx-1');
    expect(second.transactionId).toBe(first.transactionId);
  });

  it('rejects a transaction without pcbTransactionNumber even if transactionId exists', () => {
    const result = validateTransaction(raw({ pcbTransactionNumber: undefined }), accountId);
    expect(result.transaction).toBeUndefined();
    expect(result.invalid.reasons).toEqual(['Missing stable transaction number (needed to prevent duplicates)']);
  });

  it('accepts either sign for DEBIT and CREDIT', () => {
    expect(validateTransaction(raw({ signedFinalAmount: -73.32 }), accountId).transaction).toBeDefined();
    expect(
      validateTransaction(raw({ debitCredit: 'CREDIT', signedFinalAmount: -50 }), accountId).transaction,
    ).toBeDefined();
    expect(
      validateTransaction(raw({ debitCredit: 'CREDIT', signedFinalAmount: 50 }), accountId).transaction,
    ).toBeDefined();
  });

  it('normalizes tolerable variations instead of rejecting them', () => {
    const result = validateTransaction(
      raw({
        accountId: undefined,
        pcbTransactionNumber: 12345,
        postedDate: '2026-11-30T05:00:00Z',
        debitCredit: ' credit ',
        currencyCode: undefined,
        signedFinalAmount: '4.29',
      }),
      accountId,
    );

    expect(result.transaction).toMatchObject({
      accountId,
      transactionId: '12345',
      postedDate: '2026-11-30',
      debitCredit: 'CREDIT',
      currencyCode: 'CAD',
      signedFinalAmount: 4.29,
    });
  });

  it('accepts lowercase CAD and a zero amount', () => {
    expect(
      validateTransaction(raw({ currencyCode: 'cad', signedFinalAmount: 0 }), accountId).transaction,
    ).toBeDefined();
  });

  it('reports every failed check with a readable reason', () => {
    const result = validateTransaction(
      raw({
        accountId: 'other-account',
        pcbTransactionNumber: '  ',
        postedDate: 'yesterday',
        signedFinalAmount: 'n/a',
        debitCredit: 'PAYMENT',
        currencyCode: 'USD',
      }),
      accountId,
    );

    expect(result.transaction).toBeUndefined();
    expect(result.invalid).toEqual({
      description: 'NO FRILLS',
      reasons: [
        'Belongs to a different account',
        'Missing stable transaction number (needed to prevent duplicates)',
        'Unreadable posted date ("yesterday")',
        'Unreadable amount ("n/a")',
        'Unknown debit/credit indicator ("PAYMENT")',
        'Currency is "USD", not CAD',
      ],
    });
  });

  it('never includes the account ID in the report', () => {
    const result = validateTransaction(raw({ accountId: 'secret-account-id' }), accountId);
    expect(JSON.stringify(result.invalid)).not.toContain('secret-account-id');
    expect(JSON.stringify(result.invalid)).not.toContain(accountId);
  });

  it('keeps the readable id, date, and amount on an invalid transaction', () => {
    expect(validateTransaction(raw({ debitCredit: undefined, merchantName: undefined }), accountId).invalid).toEqual({
      id: 'tx-1',
      date: '2026-11-30',
      description: 'NO FRILLS #123',
      amount: 73.32,
      reasons: ['Unknown debit/credit indicator (missing)'],
    });
  });

  it('rejects non-finite amounts and non-object records', () => {
    expect(validateTransaction(raw({ signedFinalAmount: Number.NaN }), accountId).invalid.reasons).toEqual([
      'Unreadable amount (NaN)',
    ]);
    expect(validateTransaction(raw({ signedFinalAmount: { value: 1 } }), accountId).invalid.reasons).toEqual([
      'Unreadable amount (object)',
    ]);
    expect(validateTransaction(null, accountId).invalid).toEqual({ reasons: ['Unreadable transaction record'] });
    expect(validateTransaction([], accountId).invalid).toEqual({ reasons: ['Unreadable transaction record'] });
  });

  it('truncates long descriptions', () => {
    const { invalid } = validateTransaction(raw({ merchantName: 'X'.repeat(60), debitCredit: '' }), accountId);
    expect(invalid.description).toHaveLength(40);
    expect(invalid.description.endsWith('…')).toBe(true);
  });
});
