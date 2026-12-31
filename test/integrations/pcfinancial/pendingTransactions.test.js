import {
  createApi,
  parsePendingTransactions,
  validateTransactions,
} from '../../../src/integrations/pcfinancial/source/api';
import {
  extractUtcTimestamp,
  isAwaitingSettlement,
  isDateOnlyTimestamp,
  toSourceDate,
  validatePendingTransaction,
  validateTransaction,
} from '../../../src/integrations/pcfinancial/source/transactionValidation';
import syncHooks, {
  getPendingIdFields,
  processTransaction,
} from '../../../src/integrations/pcfinancial/sinks/monarch/syncHooks';
import source from '../../../src/integrations/pcfinancial/source/accountSource';
import { useSource } from '../../helpers/accountSource';
import manifest from '../../../src/integrations/pcfinancial/manifest';
import { separateAndDeduplicateTransactions } from '../../../src/services/common/pendingReconciliation';
import { generatePendingTransactionId } from '../../../src/core/transactionIds';

// All IDs, codes and amounts below are invented.
const accountId = 's1d-00000000000000000000000000000001';

/** A raw entry from /authorized-transactions */
const pendingRaw = (extra = {}) => ({
  accountId,
  authorizedTimestamp: '2026-12-01T18:30:00-05:00',
  description: 'Token Auth Request',
  debitCredit: 'DEBIT',
  signedFinalAmount: 40,
  originalAmount: 40,
  authorizationCode: '12345A',
  merchantName: 'EXAMPLE GROCER #100',
  merchantCategoryGroupCode: 'FOOD-GROCERIES',
  merchantCategoryGroupLabel: 'Food and Groceries',
  authorizedTransactionId: '2026-12-0118:30:00',
  authorizedTransactionType: 'TOKEN_AUTH_REQUEST',
  authorizedTransactionStatus: 'APPROVED',
  authorizedTransactionState: 'REAL_TIME_AUTHORIZATION',
  currencyCode: 'CAD',
  ...extra,
});

/** The same purchase as it appears in /posted-transactions once settled */
const postedRaw = (extra = {}) => ({
  accountId,
  transactionId: 'per-request-id',
  pcbTransactionNumber: 'pcb-0001',
  authorizedTimestamp: '2026-12-01T23:30:00Z',
  transactionTimestamp: '2026-12-01T23:30:00Z',
  postedDate: '2026-12-02',
  authorizationCode: '12345A',
  debitCredit: 'DEBIT',
  currencyCode: 'CAD',
  merchantName: 'EXAMPLE GROCER #100',
  description: 'EXAMPLE GROCER #100 TORONTO ON',
  signedFinalAmount: 45,
  ...extra,
});

/**
 * The same purchase freshly posted: no pcbTransactionNumber or settlementDate
 * yet, type UNCATEGORIZED, and the time reduced to Eastern midnight.
 */
const unsettledRaw = (extra = {}) => {
  const tx = postedRaw({
    authorizedTimestamp: '2026-12-01T00:00:00-05:00',
    transactionTimestamp: '2026-12-01T00:00:00-05:00',
    type: 'UNCATEGORIZED',
    ...extra,
  });
  delete tx.pcbTransactionNumber;
  return tx;
};

function jsonResponse(data, status = 200) {
  return { status, responseText: JSON.stringify(data), responseHeaders: '', response: null };
}

describe('extractUtcTimestamp', () => {
  it('normalizes offset and Z timestamps to the same UTC instant', () => {
    expect(extractUtcTimestamp('2026-12-01T18:30:00-05:00')).toBe('2026-12-01T23:30:00.000Z');
    expect(extractUtcTimestamp('2026-12-01T23:30:00Z')).toBe('2026-12-01T23:30:00.000Z');
  });

  it('rejects timestamps without a zone, garbage and non-strings', () => {
    expect(extractUtcTimestamp('2026-12-01T18:30:00')).toBeNull();
    expect(extractUtcTimestamp('2026-12-01')).toBeNull();
    expect(extractUtcTimestamp('2026-13-45T99:00:00Z')).toBeNull();
    expect(extractUtcTimestamp(undefined)).toBeNull();
    expect(extractUtcTimestamp(123)).toBeNull();
  });
});

describe('validatePendingTransaction', () => {
  it('normalizes an approved authorization to the posted shape', () => {
    const { transaction } = validatePendingTransaction(pendingRaw(), accountId);
    expect(transaction).toMatchObject({
      accountId,
      transactionId: '12345A',
      authorizationCode: '12345A',
      authorizedTimestamp: '2026-12-01T23:30:00.000Z',
      transactionTimestamp: '2026-12-01T23:30:00.000Z',
      postedDate: '2026-12-01',
      signedFinalAmount: 40,
      debitCredit: 'DEBIT',
      currencyCode: 'CAD',
      isPending: true,
      merchantCategoryGroupCode: 'FOOD-GROCERIES',
      description: 'EXAMPLE GROCER #100',
      authorizationDescription: 'Token Auth Request',
    });
  });

  it('keeps the authorization description when there is no merchant name', () => {
    const { transaction } = validatePendingTransaction(pendingRaw({ merchantName: undefined }), accountId);
    expect(transaction.description).toBe('Token Auth Request');
  });

  it('skips declined authorizations', () => {
    expect(validatePendingTransaction(pendingRaw({ authorizedTransactionStatus: 'DECLINED' }), accountId)).toEqual({
      skipped: true,
    });
  });

  it('accepts an authorization with no status', () => {
    const { transaction } = validatePendingTransaction(
      pendingRaw({ authorizedTransactionStatus: undefined }),
      accountId,
    );
    expect(transaction).toBeDefined();
  });

  it('reports every problem with a pending transaction', () => {
    const result = validatePendingTransaction(
      pendingRaw({
        accountId: 'other',
        authorizationCode: ' ',
        signedFinalAmount: 'abc',
        debitCredit: 'X',
        currencyCode: 'USD',
      }),
      accountId,
    );
    expect(result.invalid).toEqual({
      date: '2026-12-01',
      description: 'EXAMPLE GROCER #100',
      reasons: [
        'Belongs to a different account',
        'Missing authorization code (needed to match the posted transaction)',
        'Unreadable amount ("abc")',
        'Unknown debit/credit indicator ("X")',
        'Currency is "USD", not CAD',
      ],
    });
  });

  it('leaves the description out of the report when there is no merchant or description', () => {
    const result = validatePendingTransaction(
      pendingRaw({ merchantName: ' ', description: undefined, debitCredit: 'X' }),
      accountId,
    );
    expect(result.invalid).not.toHaveProperty('description');
    expect(result.invalid.reasons).toEqual(['Unknown debit/credit indicator ("X")']);
  });

  it('reports an unreadable authorization time and non-object records', () => {
    expect(validatePendingTransaction(pendingRaw({ authorizedTimestamp: 'soon' }), accountId).invalid).toMatchObject({
      id: '12345A',
      reasons: ['Unreadable authorization time ("soon")'],
    });
    expect(validatePendingTransaction(null, accountId).invalid).toEqual({
      reasons: ['Unreadable pending transaction record'],
    });
  });
});

describe('parsePendingTransactions', () => {
  it('returns approved transactions oldest-first and reports invalid ones', () => {
    const result = parsePendingTransactions(
      {
        data: [
          pendingRaw({ authorizationCode: 'NEW001', authorizedTimestamp: '2026-12-03T10:00:00-05:00' }),
          pendingRaw({ authorizationCode: 'DEC001', authorizedTransactionStatus: 'DECLINED' }),
          pendingRaw({ authorizationCode: 'BAD001', debitCredit: 'REVERSAL' }),
          pendingRaw({ authorizationCode: 'OLD001', authorizedTimestamp: '2026-12-01T10:00:00-05:00' }),
        ],
      },
      accountId,
    );

    expect(result.transactions.map((tx) => tx.transactionId)).toEqual(['OLD001', 'NEW001']);
    expect(result.invalid.map((tx) => tx.id)).toEqual(['BAD001']);
  });

  it('accepts an empty list and rejects a response without data', () => {
    expect(parsePendingTransactions({ data: [] }, accountId)).toEqual({ transactions: [], invalid: [] });
    expect(() => parsePendingTransactions({ fault: {} }, accountId)).toThrow('pending transaction response');
    expect(() => parsePendingTransactions(null, accountId)).toThrow('pending transaction response');
  });
});

describe('PC Financial API getPendingTransactions', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.sessionStorage.setItem(
      'CREDENTIALS',
      JSON.stringify({
        access_token: 'test-access-token',
        x_pcf_csrf_token: 'test-csrf-token',
      }),
    );
  });

  it('requests the unpaginated authorized-transactions endpoint for the session account', async () => {
    const httpClient = { request: vi.fn().mockResolvedValueOnce(jsonResponse({ data: [pendingRaw()] })) };
    const api = createApi(httpClient);

    const result = await api.getPendingTransactions(accountId);

    expect(httpClient.request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'GET',
        url: `https://app.pcfinancial.ca/inet/banking/v2.0/accounts/${accountId}/authorized-transactions`,
      }),
    );
    expect(result.transactions).toHaveLength(1);
    expect(result.invalid).toEqual([]);
  });

  it('surfaces server errors', async () => {
    const httpClient = {
      request: vi.fn().mockResolvedValueOnce(jsonResponse({ fault: { faultstring: 'boom' } }, 500)),
    };
    await expect(createApi(httpClient).getPendingTransactions(accountId)).rejects.toThrow('HTTP 500');
  });
});

describe('PC Financial pending ↔ posted matching', () => {
  const pending = () => validatePendingTransaction(pendingRaw(), accountId).transaction;
  const posted = (extra) => validateTransaction(postedRaw(extra), accountId).transaction;

  it('gives the pending and posted versions of one purchase the same ID fields despite a changed amount', () => {
    expect(getPendingIdFields(pending())).toEqual(['auth', '12345A', '2026-12-01', 'DEBIT']);
    expect(getPendingIdFields(posted())).toEqual(getPendingIdFields(pending()));
  });

  it('gives the same hash ID to both versions', async () => {
    const pendingId = await generatePendingTransactionId(manifest.txIdPrefix, getPendingIdFields(pending()));
    const postedId = await generatePendingTransactionId(manifest.txIdPrefix, getPendingIdFields(posted()));
    expect(pendingId).toMatch(/^pcf-tx:[a-f0-9]{16}$/);
    expect(postedId).toBe(pendingId);
  });

  it('separates a different authorization code, date or direction', () => {
    const base = getPendingIdFields(pending());
    expect(getPendingIdFields(posted({ authorizationCode: '99999Z' }))).not.toEqual(base);
    expect(getPendingIdFields(posted({ authorizedTimestamp: '2026-12-02T23:30:00Z' }))).not.toEqual(base);
    expect(getPendingIdFields(posted({ debitCredit: 'CREDIT' }))).not.toEqual(base);
  });

  it('hashes posted transactions without an authorization by their stable number', () => {
    expect(getPendingIdFields(posted({ authorizationCode: undefined }))).toEqual(['posted', 'pcb-0001']);
    expect(getPendingIdFields(posted({ authorizedTimestamp: undefined }))).toEqual(['posted', 'pcb-0001']);
  });

  it('uses empty values for missing fields on unvalidated records', () => {
    expect(getPendingIdFields({ authorizationCode: '12345A', authorizedTimestamp: '2026-12-01T23:30:00Z' })).toEqual([
      'auth',
      '12345A',
      '2026-12-01',
      '',
    ]);
    expect(getPendingIdFields({})).toEqual(['posted', '']);
  });

  it('drops a pending transaction once its posted version is in the feed', async () => {
    const result = await separateAndDeduplicateTransactions({
      txIdPrefix: manifest.txIdPrefix,
      getPendingIdFields,
      settled: [posted()],
      pending: [
        pending(),
        validatePendingTransaction(pendingRaw({ authorizationCode: '22222B' }), accountId).transaction,
      ],
    });
    expect(result.duplicatesRemoved).toBe(1);
    expect(result.pending.map((tx) => tx.authorizationCode)).toEqual(['22222B']);
  });

  it('settles at the posted amount in Monarch sign convention', () => {
    expect(syncHooks.getSettledAmount(posted())).toBe(-45);
    expect(syncHooks.getSettledAmount(posted({ debitCredit: 'CREDIT', signedFinalAmount: -10 }))).toBe(10);
  });
});

describe('PC Financial pending sync hooks', () => {
  const pendingWithId = () => ({
    ...validatePendingTransaction(pendingRaw(), accountId).transaction,
    generatedId: 'pcf-tx:0123456789abcdef',
    txHashId: 'pcf-tx:0123456789abcdef',
  });

  it('returns posted and pending transactions and merges invalid reports', async () => {
    const pendingTx = validatePendingTransaction(pendingRaw(), accountId).transaction;
    const api = {
      getBalance: vi.fn(),
      getPostedTransactions: vi
        .fn()
        .mockResolvedValue(() => ({ transactions: [], unsettled: [], invalid: [{ id: 'p', reasons: ['x'] }] })),
      getPendingTransactions: vi
        .fn()
        .mockResolvedValue({ transactions: [pendingTx], invalid: [{ id: 'q', reasons: ['y'] }] }),
    };
    const fetched = await useSource(source, syncHooks).fetchTransactions(api, accountId, '2026-12-01', {
      onProgress: vi.fn(),
    });
    expect(fetched.pending).toEqual([{ ...pendingTx, matchDate: '2026-12-01' }]);
    expect(fetched.invalid.map((tx) => tx.id)).toEqual(['p', 'q']);
  });

  it('processes pending transactions with their generated ID', () => {
    const { pending } = syncHooks.processTransactions([], [pendingWithId()], { includePending: true });
    expect(pending).toEqual([
      {
        date: expect.stringMatching(/^2026-12-0[12]$/),
        merchant: expect.any(String),
        originalStatement: 'EXAMPLE GROCER #100',
        amount: -40,
        referenceNumber: 'pcf-tx:0123456789abcdef',
        isPending: true,
        pendingId: 'pcf-tx:0123456789abcdef',
        autoCategory: null,
        bankCategoryCode: 'FOOD-GROCERIES',
        bankCategoryLabel: 'Food and Groceries',
        txHashId: 'pcf-tx:0123456789abcdef',
      },
    ]);
    expect(syncHooks.getPendingRefId(pending[0])).toBe('pcf-tx:0123456789abcdef');
  });

  it('drops pending transactions when includePending is off or no ID was generated', () => {
    expect(syncHooks.processTransactions([], [pendingWithId()], { includePending: false }).pending).toEqual([]);
    const { generatedId, ...withoutId } = pendingWithId();
    expect(generatedId).toBeDefined();
    expect(syncHooks.processTransactions([], [withoutId], { includePending: true }).pending).toEqual([]);
  });

  it('always writes the pending ID to notes, and never the settled reference for pending rows', () => {
    const tx = { isPending: true, pendingId: 'pcf-tx:0123456789abcdef', referenceNumber: 'pcf-tx:0123456789abcdef' };
    expect(syncHooks.buildTransactionNotes(tx, { storeTransactionDetailsInNotes: false })).toBe(
      'pcf-tx:0123456789abcdef',
    );
    expect(syncHooks.buildTransactionNotes(tx, { storeTransactionDetailsInNotes: true })).toBe(
      'pcf-tx:0123456789abcdef',
    );
  });

  it('writes empty notes for a pending row without an ID', () => {
    expect(
      syncHooks.buildTransactionNotes(
        { isPending: true, pendingId: null, referenceNumber: 'x' },
        { storeTransactionDetailsInNotes: true },
      ),
    ).toBe('');
  });
});

describe('Eastern-time helpers', () => {
  it('gives the Eastern calendar date of a UTC timestamp, across DST', () => {
    expect(toSourceDate('2026-12-02T03:30:00.000Z')).toBe('2026-12-01'); // 22:30 EST
    expect(toSourceDate('2026-12-01T05:00:00.000Z')).toBe('2026-12-01'); // midnight EST
    expect(toSourceDate('2026-07-01T03:30:00.000Z')).toBe('2026-06-30'); // 23:30 EDT
  });

  it('recognizes date-only (midnight with offset) timestamps', () => {
    expect(isDateOnlyTimestamp('2026-12-01T00:00:00-05:00')).toBe(true);
    expect(isDateOnlyTimestamp('2026-07-01T00:00:00.000-04:00')).toBe(true);
    expect(isDateOnlyTimestamp('2026-12-01T00:00:00Z')).toBe(false);
    expect(isDateOnlyTimestamp('2026-12-01T18:30:00-05:00')).toBe(false);
    expect(isDateOnlyTimestamp(undefined)).toBe(false);
  });

  it('detects posted records still awaiting settlement', () => {
    expect(isAwaitingSettlement(unsettledRaw())).toBe(true);
    expect(isAwaitingSettlement(postedRaw())).toBe(false);
    expect(isAwaitingSettlement(unsettledRaw({ authorizationCode: undefined }))).toBe(false);
    expect(isAwaitingSettlement(null)).toBe(false);
    expect(isAwaitingSettlement([])).toBe(false);
  });
});

describe('PC Financial posted transactions awaiting settlement', () => {
  it('returns unsettled records as pending instead of reporting them invalid', () => {
    const result = validateTransactions(
      [postedRaw(), unsettledRaw({ authorizationCode: '22222B' })],
      accountId,
      '2026-12-05',
    );

    expect(result.transactions).toEqual([]); // filtered by fromDate
    expect(result.invalid).toEqual([]);
    expect(result.unsettled).toHaveLength(1);
    expect(result.unsettled[0]).toMatchObject({
      transactionId: '22222B',
      postedDate: '2026-12-01',
      isPending: true,
      signedFinalAmount: 45,
    });
    expect(result.unsettled[0].transactionTimestamp).toBeUndefined();
  });

  it('reports an unsettled record it cannot read', () => {
    const result = validateTransactions([unsettledRaw({ authorizedTimestamp: 'n/a' })], accountId, '2026-12-01');
    expect(result.unsettled).toEqual([]);
    expect(result.invalid[0].reasons).toEqual(['Unreadable authorization time ("n/a")']);
  });

  it('drops an unsettled record with a declined status', () => {
    const result = validateTransactions(
      [unsettledRaw({ authorizedTransactionStatus: 'DECLINED' })],
      accountId,
      '2026-12-01',
    );
    expect(result).toEqual({ transactions: [], unsettled: [], invalid: [] });
  });

  it('dates an unsettled record by its posted date wherever the user is', () => {
    const tx = validatePendingTransaction(unsettledRaw(), accountId).transaction;
    // Eastern midnight is 21:00 the day before in Vancouver; the date must not move.
    expect(processTransaction(tx, 'America/Vancouver', 'pcf-tx:0123456789abcdef').date).toBe('2026-12-01');
  });

  it('matches an evening purchase across pending, unsettled and settled forms', () => {
    // 22:30 Eastern on Dec 1 is already Dec 2 in UTC.
    const pendingTx = validatePendingTransaction(
      pendingRaw({ authorizedTimestamp: '2026-12-01T22:30:00-05:00' }),
      accountId,
    ).transaction;
    const unsettledTx = validatePendingTransaction(unsettledRaw(), accountId).transaction;
    const settledTx = validateTransaction(
      postedRaw({ authorizedTimestamp: '2026-12-02T03:30:00Z' }),
      accountId,
    ).transaction;

    const expected = ['auth', '12345A', '2026-12-01', 'DEBIT'];
    expect(getPendingIdFields(pendingTx)).toEqual(expected);
    expect(getPendingIdFields(unsettledTx)).toEqual(expected);
    expect(getPendingIdFields(settledTx)).toEqual(expected);
  });

  it('merges unsettled records with authorizations, oldest-first', async () => {
    const unsettledTx = validatePendingTransaction(
      unsettledRaw({ authorizationCode: 'OLD001' }),
      accountId,
    ).transaction;
    const pendingTx = validatePendingTransaction(
      pendingRaw({
        authorizationCode: 'NEW001',
        authorizedTimestamp: '2026-12-03T10:00:00-05:00',
      }),
      accountId,
    ).transaction;
    const api = {
      getBalance: vi.fn(),
      getPostedTransactions: vi
        .fn()
        .mockResolvedValue(() => ({ transactions: [], unsettled: [unsettledTx], invalid: [] })),
      getPendingTransactions: vi.fn().mockResolvedValue({ transactions: [pendingTx], invalid: [] }),
    };

    const fetched = await useSource(source, syncHooks).fetchTransactions(api, accountId, '2026-12-01', {
      onProgress: vi.fn(),
    });

    expect(fetched.pending.map((tx) => tx.authorizationCode)).toEqual(['OLD001', 'NEW001']);
    expect(fetched.invalid).toEqual([]);
  });
});
