import accountService from '../../../src/services/common/accountService';
import { generatePendingTransactionId } from '../../../src/services/common/pendingReconciliation';
import {
  getPendingIdFields,
  loadUploadedPendingIds,
  resolveMatchDates,
  shiftDate,
} from '../../../src/integrations/pcfinancial/sinks/monarch/pendingMatching';
import {
  validatePendingTransaction,
  validateTransaction,
} from '../../../src/integrations/pcfinancial/source/transactionValidation';

// All IDs, codes and amounts below are invented.
const accountId = 's1d-00000000000000000000000000000001';

const base = {
  accountId,
  authorizationCode: '12345A',
  debitCredit: 'DEBIT',
  currencyCode: 'CAD',
  merchantName: 'EXAMPLE STORE',
  signedFinalAmount: 20,
};

/** Pending form: real authorization time with an offset */
const pending = (authorizedTimestamp) =>
  validatePendingTransaction({ ...base, authorizedTimestamp }, accountId).transaction;

/** Freshly posted form: midnight-only time, no pcbTransactionNumber */
const unsettled = (date) =>
  validatePendingTransaction(
    {
      ...base,
      authorizedTimestamp: `${date}T00:00:00-05:00`,
      transactionTimestamp: `${date}T00:00:00-05:00`,
      postedDate: date,
    },
    accountId,
  ).transaction;

/** Settled form: real authorization time in UTC */
const settled = (authorizedTimestamp) =>
  validateTransaction(
    {
      ...base,
      pcbTransactionNumber: 'pcb-1',
      transactionId: 'x',
      authorizedTimestamp,
      transactionTimestamp: authorizedTimestamp,
      postedDate: '2026-12-03',
    },
    accountId,
  ).transaction;

const idOf = (tx) => generatePendingTransactionId('pcf-tx', getPendingIdFields(tx));

describe('shiftDate', () => {
  it('shifts across month and year boundaries', () => {
    expect(shiftDate('2026-12-01', -1)).toBe('2026-11-30');
    expect(shiftDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDate('2026-03-08', 0)).toBe('2026-03-08');
  });
});

describe('loadUploadedPendingIds', () => {
  afterEach(() => vi.restoreAllMocks());

  it('returns only pcf-tx IDs from the account dedup store', () => {
    vi.spyOn(accountService, 'getAccountData').mockReturnValue({
      uploadedTransactions: [
        { id: 'pcf-tx:aaaa', date: '2026-12-01' },
        { id: 'pcb-1', date: '2026-12-01' },
        { id: 'pcf-tx:bbbb', date: '2026-12-02' },
      ],
    });
    expect([...loadUploadedPendingIds(accountId)].sort()).toEqual(['pcf-tx:aaaa', 'pcf-tx:bbbb']);
    expect(accountService.getAccountData).toHaveBeenCalledWith('pcfinancial', accountId);
  });

  it('returns an empty set for an account without uploads', () => {
    vi.spyOn(accountService, 'getAccountData').mockReturnValue(null);
    expect(loadUploadedPendingIds(accountId).size).toBe(0);
  });
});

describe('resolveMatchDates', () => {
  it('matches a 10:30 pm Pacific purchase whose posted date is the merchant-local date', async () => {
    // 22:30 PST on Dec 1 is 01:30 EST on Dec 2.
    const [pendingTx] = await resolveMatchDates([pending('2026-12-01T22:30:00-08:00')], new Set());
    expect(pendingTx.matchDate).toBe('2026-12-02');
    const uploaded = new Set([await idOf(pendingTx)]);

    const [unsettledTx] = await resolveMatchDates([unsettled('2026-12-01')], uploaded);
    const [settledTx] = await resolveMatchDates([settled('2026-12-02T06:30:00Z')], uploaded);

    expect(unsettledTx.matchDate).toBe('2026-12-02');
    expect(await idOf(unsettledTx)).toBe(await idOf(pendingTx));
    expect(await idOf(settledTx)).toBe(await idOf(pendingTx));
  });

  it('matches an 11:30 pm Eastern purchase whose posted date is the Eastern date', async () => {
    const [pendingTx] = await resolveMatchDates([pending('2026-12-01T23:30:00-05:00')], new Set());
    expect(pendingTx.matchDate).toBe('2026-12-01');
    const uploaded = new Set([await idOf(pendingTx)]);

    const [unsettledTx] = await resolveMatchDates([unsettled('2026-12-01')], uploaded);
    const [settledTx] = await resolveMatchDates([settled('2026-12-02T04:30:00Z')], uploaded);

    expect(await idOf(unsettledTx)).toBe(await idOf(pendingTx));
    expect(await idOf(settledTx)).toBe(await idOf(pendingTx));
  });

  it('matches a purchase first uploaded from its posted form when it settles a day later in Eastern time', async () => {
    // Never seen pending: uploaded from the posted form with the merchant-local date.
    const [unsettledTx] = await resolveMatchDates([unsettled('2026-12-01')], new Set());
    expect(unsettledTx.matchDate).toBe('2026-12-01');
    const uploaded = new Set([await idOf(unsettledTx)]);

    const [settledTx] = await resolveMatchDates([settled('2026-12-02T06:30:00Z')], uploaded);
    expect(settledTx.matchDate).toBe('2026-12-01');
  });

  it('prefers its own date when a neighbouring date is also uploaded', async () => {
    const own = pending('2026-12-02T12:00:00-05:00');
    const dayBefore = { ...own, matchDate: '2026-12-01' };
    const uploaded = new Set([await idOf(dayBefore), await idOf({ ...own, matchDate: '2026-12-02' })]);

    const [resolved] = await resolveMatchDates([own], uploaded);
    expect(resolved.matchDate).toBe('2026-12-02');
  });

  it('keeps its own date when nothing matches, and leaves unauthorized rows alone', async () => {
    const payment = validateTransaction(
      {
        accountId,
        pcbTransactionNumber: 'pcb-9',
        postedDate: '2026-12-01',
        debitCredit: 'CREDIT',
        signedFinalAmount: 100,
      },
      accountId,
    ).transaction;

    const [resolvedPending, resolvedPayment] = await resolveMatchDates(
      [pending('2026-12-01T12:00:00-05:00'), payment],
      new Set(['pcf-tx:0000000000000000']),
    );

    expect(resolvedPending.matchDate).toBe('2026-12-01');
    expect(resolvedPayment).toBe(payment);
    expect(getPendingIdFields(resolvedPayment)).toEqual(['posted', 'pcb-9']);
  });
});
