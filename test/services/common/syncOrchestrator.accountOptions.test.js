/** Orchestrator: options an integration can turn on for account types, changing IDs and details of new transactions. */

import { syncAccount } from '../../../src/services/common/syncOrchestrator';
import monarchApi from '../../../src/api/monarch';
import accountService from '../../../src/services/common/accountService';
import { executeHoldingsStep } from '../../../src/services/common/holdingsStep';
import {
  fetchMonarchPendingTransactions,
  reconcileFetchedPendingTransactions,
} from '../../../src/services/common/pendingReconciliation';
import { getTodayLocal } from '../../../src/core/utils';

vi.mock('../../../src/api/monarch', () => ({ default: { uploadBalance: vi.fn(), uploadTransactions: vi.fn() } }));
vi.mock('../../../src/services/common/holdingsStep', async (importOriginal) => ({
  ...(await importOriginal()),
  executeHoldingsStep: vi.fn(),
}));
vi.mock('../../../src/services/common/pendingReconciliation', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchMonarchPendingTransactions: vi.fn(),
  reconcileFetchedPendingTransactions: vi.fn(),
}));
vi.mock('../../../src/services/common/cardholders', async (importOriginal) => ({
  ...(await importOriginal()),
  getOwnerMode: vi.fn(() => 'on'),
}));
vi.mock('../../../src/services/common/ownerSync', () => ({
  syncTransactionOwners: vi.fn(),
  buildOwnerResolver: vi.fn(),
  formatOwnerSyncMessage: vi.fn(() => ''),
}));
vi.mock('../../../src/services/common/accountService', () => ({
  default: {
    getAccountData: vi.fn(),
    updateAccountInList: vi.fn(),
    incrementSyncCount: vi.fn(() => 1),
    isReadyForLegacyCleanup: vi.fn(() => false),
  },
}));

const PREVIOUS = {
  invertBalance: true,
  lastSyncDate: '2026-01-01',
  lastSyncBalance: 50,
  lastSyncBalanceDate: '2026-01-01',
  uploadedTransactions: [],
};

let stored;
let dialog;
let hooks;
let api;
let manifest;

const run = () =>
  syncAccount({
    integrationId: 'test',
    manifest,
    hooks,
    api,
    account: { accountId: 'a' },
    accountDisplayName: 'A',
    monarchAccount: { id: 'm-1' },
    fromDate: '2026-01-01',
    progressDialog: dialog,
  });
const lastStatus = (step) =>
  dialog.updateStepStatus.mock.calls
    .filter((call) => call[1] === step)
    .at(-1)
    ?.slice(2);

beforeEach(() => {
  vi.clearAllMocks();
  stored = { ...PREVIOUS };
  accountService.getAccountData.mockImplementation(() => stored);
  accountService.updateAccountInList.mockImplementation((_integration, _account, fields) => {
    stored = { ...stored, ...fields };
    return true;
  });
  monarchApi.uploadBalance.mockResolvedValue(true);
  monarchApi.uploadTransactions.mockResolvedValue(true);
  manifest = {
    id: 'test',
    displayName: 'Test',
    capabilities: { hasTransactions: true, hasHoldings: true, hasBalanceReconstruction: true },
  };
  dialog = {
    initSteps: vi.fn(),
    updateStepStatus: vi.fn(),
    updateProgress: vi.fn(),
    updateBalanceChange: vi.fn(),
    onCancel: vi.fn(),
    hideCancel: vi.fn(),
    showSummary: vi.fn(),
  };
  hooks = {
    fetchTransactions: vi.fn(async () => ({ settled: [{ id: 't-1' }], pending: [], metadata: {} })),
    processTransactions: () => ({
      settled: [{ id: 't-1', date: getTodayLocal(), merchant: 'Shop', amount: -5 }],
      pending: [],
    }),
    resolveCategories: async (transactions) => transactions,
    getSettledRefId: (tx) => tx.id,
    getPendingRefId: () => '',
    buildTransactionNotes: () => '',
    fetchPositions: vi.fn(),
    holdingsHooks: {},
  };
  api = { getBalance: vi.fn(async () => ({ currentBalance: 70 })) };
});

describe('capabilitiesForAccount', () => {
  it('leaves out the steps an account type does not have', async () => {
    manifest.capabilitiesForAccount = vi.fn(() => ({
      hasTransactions: false,
      hasHoldings: false,
      transactionsUnavailable: 'Unsupported account type: X',
    }));
    expect((await run()).success).toBe(true);

    expect(manifest.capabilitiesForAccount).toHaveBeenCalledWith({ accountId: 'a' });
    expect(dialog.initSteps.mock.calls[0][1].map(({ key }) => key)).toEqual(['balance', 'transactions']);
    expect(lastStatus('transactions')).toEqual(['skipped', 'Unsupported account type: X']);
    expect(hooks.fetchTransactions).not.toHaveBeenCalled();
    expect(executeHoldingsStep).not.toHaveBeenCalled();
    expect(monarchApi.uploadBalance).toHaveBeenCalledTimes(1);
  });

  it('leaves the shared manifest alone', async () => {
    manifest.capabilitiesForAccount = () => ({ hasHoldings: false });
    await run();
    expect(manifest.capabilities.hasHoldings).toBe(true);
  });
});

describe('isUploadedId', () => {
  it('decides what was uploaded before', async () => {
    stored.uploadedTransactions = [{ id: 't', date: getTodayLocal() }];
    hooks.isUploadedId = (ids, id) => ids.has(id.split('-')[0]);
    await run();
    expect(monarchApi.uploadTransactions).not.toHaveBeenCalled();
  });
});

describe('enrichTransactions', () => {
  beforeEach(() => {
    stored.uploadedTransactions = [{ id: 't-1', date: getTodayLocal() }];
    hooks.processTransactions = () => ({
      settled: ['t-1', 't-2'].map((id) => ({ id, date: getTodayLocal(), merchant: 'Shop', amount: -5 })),
      pending: [],
    });
    hooks.buildTransactionNotes = (tx) => tx.memo;
  });

  it('gets only the new transactions, and what it returns is uploaded', async () => {
    hooks.enrichTransactions = vi.fn(async (_api, _id, transactions, { onProgress }) => {
      onProgress('Loading details...');
      return transactions.map((tx) => ({ ...tx, memo: 'Extra detail' }));
    });
    stored.storeTransactionDetailsInNotes = true;
    await run();

    expect(hooks.enrichTransactions).toHaveBeenCalledWith(
      api,
      'a',
      [expect.objectContaining({ id: 't-2' })],
      expect.any(Object),
    );
    expect(dialog.updateStepStatus).toHaveBeenCalledWith('a', 'transactions', 'processing', 'Loading details...');
    expect(monarchApi.uploadTransactions.mock.calls[0][1]).toContain('Extra detail');
    expect(stored.uploadedTransactions.map(({ id }) => id).sort()).toEqual(['t-1', 't-2']);
  });

  it('is not called when nothing is new', async () => {
    hooks.enrichTransactions = vi.fn();
    stored.uploadedTransactions.push({ id: 't-2', date: getTodayLocal() });
    expect((await run()).success).toBe(true);
    expect(hooks.enrichTransactions).not.toHaveBeenCalled();
  });

  it('uploads nothing when it fails, and retries next time', async () => {
    hooks.enrichTransactions = async () => {
      throw new Error('no details');
    };
    expect((await run()).success).toBe(false);
    expect(monarchApi.uploadTransactions).not.toHaveBeenCalled();
    expect(stored.lastSyncDate).toBe('2026-01-01');
    expect(stored.uploadedTransactions).toHaveLength(1);
  });
});

describe('reconcilePending', () => {
  const PENDING_TAG = { id: 'tag', name: 'Pending' };

  beforeEach(() => {
    fetchMonarchPendingTransactions.mockResolvedValue({
      pendingTag: PENDING_TAG,
      oldestPendingDate: '2026-01-01',
      monarchPendingTransactions: [{ id: 'x', notes: 'other-id:1' }],
    });
    hooks.fetchTransactions = async () => ({ settled: [{ id: 't-1' }], pending: [], metadata: { feed: [1] } });
    hooks.reconcilePending = vi.fn(async () => ({
      success: true,
      settled: 1,
      cancelled: 0,
      failed: 0,
      error: null,
      settledRefIds: ['t-1'],
    }));
  });

  it('replaces the shared matching, and settled transactions are not uploaded again', async () => {
    stored.includePendingTransactions = false;
    await run();
    expect(hooks.reconcilePending).toHaveBeenCalledWith({
      accountId: 'a',
      pendingTag: PENDING_TAG,
      monarchPendingTransactions: [{ id: 'x', notes: 'other-id:1' }],
      metadata: { feed: [1] },
      readDetails: expect.any(Function),
    });
    expect(reconcileFetchedPendingTransactions).not.toHaveBeenCalled();
    expect(monarchApi.uploadTransactions).not.toHaveBeenCalled();
    expect(stored.uploadedTransactions.map(({ id }) => id)).toEqual(['t-1']);
    expect(lastStatus('pending')).toEqual(['success', '1 settled']);
  });

  it('is left out for accounts without pending transactions', async () => {
    manifest.capabilitiesForAccount = () => ({ hasPendingTransactions: false });
    await run();
    expect(hooks.reconcilePending).not.toHaveBeenCalled();
    expect(lastStatus('pending')).toBeUndefined();
  });
});

describe('onBalanceUploaded', () => {
  beforeEach(() => {
    hooks.onBalanceUploaded = vi.fn();
  });

  it('gets the uploaded balances in the source sign', async () => {
    const history = [
      { date: '2026-01-02', amount: 60 },
      { date: '2026-01-03', amount: 70 },
    ];
    hooks.fetchBalanceHistory = async () => history;
    await run();
    expect(hooks.onBalanceUploaded).toHaveBeenCalledWith({ accountId: 'a', firstSync: false, balances: history });
  });

  it("gets today's balance without a history", async () => {
    await run();
    expect(hooks.onBalanceUploaded).toHaveBeenCalledWith({
      accountId: 'a',
      firstSync: false,
      balances: [{ date: getTodayLocal(), amount: 70 }],
    });
  });

  it('is not called when Monarch refuses the balance', async () => {
    monarchApi.uploadBalance.mockRejectedValue(new Error('refused'));
    await run();
    expect(hooks.onBalanceUploaded).not.toHaveBeenCalled();
  });
});
