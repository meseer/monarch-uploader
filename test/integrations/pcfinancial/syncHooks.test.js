import syncHooks, {
  getLocalTransactionDate,
  processTransaction,
  toMonarchAmount,
} from '../../../src/integrations/pcfinancial/sinks/monarch/syncHooks';
import source from '../../../src/integrations/pcfinancial/source/accountSource';
import { useSource } from '../../helpers/accountSource';

describe('PC Financial sync hooks', () => {
  it('fetches and processes posted transactions', async () => {
    const raw = {
      accountId: 'acc-1',
      transactionId: 'tx-1',
      postedDate: '2026-09-23',
      debitCredit: 'DEBIT',
      currencyCode: 'CAD',
      merchantName: 'NO FRILLS',
      description: 'NO FRILLS #123',
      signedFinalAmount: -24.5,
    };
    const invalid = [{ id: 'tx-bad', date: '2026-09-22', reasons: ['Unknown debit/credit indicator (missing)'] }];
    const api = {
      getBalance: vi.fn(),
      getPostedTransactions: vi.fn().mockResolvedValue(() => ({ transactions: [raw], unsettled: [], invalid })),
      getPendingTransactions: vi.fn().mockResolvedValue({ transactions: [], invalid: [] }),
    };
    const onProgress = vi.fn();

    const fetched = await useSource(source, syncHooks).fetchTransactions(api, 'acc-1', '2026-09-01', { onProgress });
    const processed = syncHooks.processTransactions(fetched.settled, fetched.pending, { includePending: false });

    expect(onProgress).toHaveBeenCalledWith('Fetching posted transactions...');
    expect(onProgress).toHaveBeenCalledWith('Fetching pending transactions...');
    expect(api.getPendingTransactions).toHaveBeenCalledWith('acc-1');
    expect(fetched.invalid).toEqual(invalid);
    expect(processed.settled).toEqual([
      {
        date: '2026-09-23',
        merchant: 'No Frills',
        originalStatement: 'NO FRILLS #123',
        amount: -24.5,
        referenceNumber: 'tx-1',
        isPending: false,
        pendingId: null,
        autoCategory: null,
        bankCategoryCode: null,
        bankCategoryLabel: null,
      },
    ]);
    expect(syncHooks.getSettledRefId(processed.settled[0])).toBe('tx-1');
    expect(syncHooks.getPendingRefId({})).toBe('');
  });

  it('sanitizes merchant names and carries the category group through', () => {
    const base = {
      accountId: 'acc-1',
      postedDate: '2026-11-30',
      currencyCode: 'CAD',
      debitCredit: 'DEBIT',
      transactionTimestamp: '2026-11-29T19:05:29Z',
    };
    expect(
      processTransaction(
        {
          ...base,
          transactionId: 'a',
          signedFinalAmount: 73.32,
          description: "NOFRILLS DEAN'S #3410    VANCOUVER    BC",
          merchantName: "NOFRILLS DEAN'S #3410",
          merchantCategoryCode: '5411',
          merchantCategoryGroupCode: 'FOOD-GROCERIES',
          merchantCategoryGroupLabel: 'Food and Groceries',
        },
        'America/Vancouver',
      ),
    ).toMatchObject({
      merchant: "Nofrills Dean's",
      originalStatement: "NOFRILLS DEAN'S #3410    VANCOUVER    BC",
      bankCategoryCode: 'FOOD-GROCERIES',
      bankCategoryLabel: 'Food and Groceries',
    });
    expect(
      processTransaction({
        ...base,
        transactionId: 'b',
        signedFinalAmount: 4.29,
        merchantName: 'SHOPPERS DRUG MART #22',
        merchantCategoryGroupCode: '  ',
        merchantCategoryGroupLabel: 5,
      }),
    ).toMatchObject({ merchant: 'Shoppers Drug Mart', bankCategoryCode: null, bankCategoryLabel: null });
  });

  it('takes the amount direction from debitCredit, not the sign of signedFinalAmount', () => {
    expect(toMonarchAmount({ debitCredit: 'DEBIT', signedFinalAmount: 73.32 })).toBe(-73.32);
    expect(toMonarchAmount({ debitCredit: 'DEBIT', signedFinalAmount: -4.29 })).toBe(-4.29);
    expect(toMonarchAmount({ debitCredit: 'CREDIT', signedFinalAmount: -100 })).toBe(100);
    expect(toMonarchAmount({ debitCredit: 'CREDIT', signedFinalAmount: 100 })).toBe(100);
  });

  it('uploads a DEBIT purchase with a positive source amount as an expense', () => {
    expect(
      processTransaction({
        accountId: 'acc-1',
        transactionId: 'tx-4',
        postedDate: '2026-11-30',
        debitCredit: 'DEBIT',
        currencyCode: 'CAD',
        merchantName: 'SHOPPERS',
        signedFinalAmount: 73.32,
      }).amount,
    ).toBe(-73.32);
  });

  it('falls back to description or Unknown merchant when merchantName is absent', () => {
    expect(
      processTransaction({
        accountId: 'acc-1',
        transactionId: 'tx-2',
        postedDate: '2026-09-24',
        debitCredit: 'CREDIT',
        currencyCode: 'CAD',
        description: 'PAYMENT THANK YOU',
        signedFinalAmount: 100,
      }),
    ).toMatchObject({
      merchant: 'Payment Thank You',
      originalStatement: 'PAYMENT THANK YOU',
      amount: 100,
    });

    expect(
      processTransaction({
        accountId: 'acc-1',
        transactionId: 'tx-3',
        postedDate: '2026-09-25',
        debitCredit: 'DEBIT',
        currencyCode: 'CAD',
        signedFinalAmount: -5,
      }),
    ).toMatchObject({
      merchant: 'Unknown merchant',
      originalStatement: 'Unknown merchant',
    });
  });

  it('includes transaction reference in notes only when storeTransactionDetailsInNotes is enabled', () => {
    const tx = { referenceNumber: 'tx-99', isPending: false };
    expect(syncHooks.buildTransactionNotes(tx, { storeTransactionDetailsInNotes: false })).toBe('');
    expect(syncHooks.buildTransactionNotes(tx, { storeTransactionDetailsInNotes: true })).toBe('tx-99');
  });

  it('suggests the account dateOpened for first sync when available', async () => {
    const api = { getAccountOpenedDate: vi.fn().mockResolvedValueOnce('2026-11-14') };
    await expect(source.suggestStartDate(api, 's1d-1234')).resolves.toEqual({
      date: '2026-11-14',
      description: 'Account opening date',
    });

    api.getAccountOpenedDate.mockResolvedValueOnce(null);
    await expect(source.suggestStartDate(api, 's1d-1234')).resolves.toBeNull();
  });

  it('builds consolidated account storage entry from discovered account metadata', () => {
    expect(
      syncHooks.buildAccountEntry({
        accountId: 's1d-1234',
        accountType: 'credit',
        accountSubtype: 'credit_card',
        productType: 'CREDIT-CARD',
        productCode: 'MX-PCE',
        maskedCardNumber: '5570',
        dateOpened: '2026-11-14',
        displayName: 'PC Mastercard (5570)',
      }),
    ).toEqual({
      id: 's1d-1234',
      accountId: 's1d-1234',
      accountType: 'credit',
      accountSubtype: 'credit_card',
      productType: 'CREDIT-CARD',
      productCode: 'MX-PCE',
      maskedCardNumber: '5570',
      endingIn: '5570',
      dateOpened: '2026-11-14',
      nickname: 'PC Mastercard (5570)',
      displayName: 'PC Mastercard (5570)',
    });
  });
});

describe('getLocalTransactionDate', () => {
  it('converts the UTC timestamp to the local date (evening purchase stays on its day)', () => {
    // 2026-11-30T03:05:29Z is 19:05 on Nov 29 in Vancouver (UTC-8)
    expect(
      getLocalTransactionDate(
        { postedDate: '2026-11-30', transactionTimestamp: '2026-11-30T03:05:29Z' },
        'America/Vancouver',
      ),
    ).toBe('2026-11-29');
  });

  it('can move the date forward for zones ahead of UTC', () => {
    expect(
      getLocalTransactionDate(
        { postedDate: '2026-11-29', transactionTimestamp: '2026-11-29T23:30:00Z' },
        'Europe/Kyiv',
      ),
    ).toBe('2026-11-30');
  });

  it('uses the local time zone by default', () => {
    const timestamp = '2026-11-29T19:05:29Z';
    const d = new Date(timestamp);
    const expected = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    expect(getLocalTransactionDate({ postedDate: '2026-11-30', transactionTimestamp: timestamp })).toBe(expected);
  });

  it('falls back to postedDate when the timestamp is missing or invalid', () => {
    expect(getLocalTransactionDate({ postedDate: '2026-11-30' })).toBe('2026-11-30');
    expect(getLocalTransactionDate({ postedDate: '2026-11-30', transactionTimestamp: 'nope' })).toBe('2026-11-30');
  });

  it('is used by processTransaction', () => {
    const result = processTransaction(
      {
        accountId: 'a',
        transactionId: 'x',
        postedDate: '2026-11-30',
        transactionTimestamp: '2026-11-30T03:05:29Z',
        debitCredit: 'DEBIT',
        currencyCode: 'CAD',
        merchantName: 'M',
        signedFinalAmount: 1,
      },
      'America/Vancouver',
    );
    expect(result.date).toBe('2026-11-29');
  });
});
