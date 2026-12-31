import monarchApi from '../../../src/api/monarch';
import { reconcileFetchedPendingTransactions } from '../../../src/services/common/pendingReconciliation';
import { resolveMatchDates } from '../../../src/integrations/pcfinancial/sinks/monarch/pendingMatching';
import syncHooks, { getPendingIdFields } from '../../../src/integrations/pcfinancial/sinks/monarch/syncHooks';
import {
  validatePendingTransaction,
  validateTransaction,
} from '../../../src/integrations/pcfinancial/source/transactionValidation';
import { generatePendingTransactionId } from '../../../src/core/transactionIds';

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
const pendingTx = () =>
  validatePendingTransaction({ ...base, authorizedTimestamp: '2026-12-01T12:00:00-05:00' }, accountId).transaction;
const settledTx = (extra = {}) =>
  validateTransaction(
    {
      ...base,
      pcbTransactionNumber: 'pcb-1',
      transactionId: 'per-request',
      authorizedTimestamp: '2026-12-01T17:00:00Z',
      transactionTimestamp: '2026-12-01T17:00:00Z',
      postedDate: '2026-12-02',
      ...extra,
    },
    accountId,
  ).transaction;

describe('getSettledRefId', () => {
  it('reads the stable number from processed and from raw validated transactions', () => {
    expect(syncHooks.getSettledRefId({ referenceNumber: 'pcb-1' })).toBe('pcb-1');
    expect(syncHooks.getSettledRefId(settledTx())).toBe('pcb-1');
    expect(syncHooks.getSettledRefId({})).toBe('');
  });
});

describe('settled transactions already uploaded as pending', () => {
  afterEach(() => vi.restoreAllMocks());

  it('marks transactions whose pending ID is uploaded', async () => {
    const uploaded = new Set([await generatePendingTransactionId('pcf-tx', getPendingIdFields(pendingTx()))]);

    const [matched] = await resolveMatchDates([settledTx()], uploaded);
    const [unmatched] = await resolveMatchDates([settledTx({ authorizationCode: '99999Z' })], uploaded);

    expect(matched.pendingIdUploaded).toBe(true);
    expect(unmatched.pendingIdUploaded).toBeUndefined();
  });

  it('does not upload a settled transaction already in Monarch as pending', () => {
    const { settled } = syncHooks.processTransactions(
      [
        { ...settledTx(), pendingIdUploaded: true },
        settledTx({ pcbTransactionNumber: 'pcb-2', authorizationCode: '22222B' }),
      ],
      [],
      { includePending: true },
    );
    expect(settled.map((tx) => tx.referenceNumber)).toEqual(['pcb-2']);
  });

  it('stores the settled reference when reconciliation settles the Monarch row', async () => {
    vi.spyOn(monarchApi, 'updateTransaction').mockResolvedValue({});
    vi.spyOn(monarchApi, 'setTransactionTags').mockResolvedValue({});
    const pendingId = await generatePendingTransactionId('pcf-tx', getPendingIdFields(pendingTx()));
    const [rawSettled] = await resolveMatchDates([settledTx()], new Set([pendingId]));

    const result = await reconcileFetchedPendingTransactions({
      txIdPrefix: 'pcf-tx',
      pendingTag: { id: 'tag-pending', name: 'Pending' },
      monarchPendingTransactions: [{ id: 'm-1', notes: pendingId, amount: -20, tags: [{ id: 'tag-pending' }] }],
      rawPending: [],
      rawSettled: [rawSettled],
      getPendingIdFields: syncHooks.getPendingIdFields,
      getSettledAmount: syncHooks.getSettledAmount,
      getSettledRefId: syncHooks.getSettledRefId,
    });

    expect(result).toMatchObject({ success: true, settled: 1, cancelled: 0, settledRefIds: ['pcb-1'] });
    expect(monarchApi.setTransactionTags).toHaveBeenCalledWith('m-1', []);
  });
});
