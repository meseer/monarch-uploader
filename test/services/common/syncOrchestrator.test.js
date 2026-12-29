/**
 * Tests for the generic sync orchestrator
 */

import { fetchMonarchPendingTransactions } from '../../../src/services/common/pendingReconciliation';
import {
  syncAccount,
  prepareAndSyncAccount,
  prepareAccountForSync,
} from '../../../src/services/common/syncOrchestrator';

// ── Mocks ───────────────────────────────────────────────────

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
  getTodayLocal: vi.fn(() => '2024-01-15'),
  getLastUpdateDate: vi.fn(() => null),
  calculateFromDateWithLookback: vi.fn(() => '2024-01-01'),
  formatDaysAgoLocal: vi.fn((days) => {
    const d = new Date(2024, 0, 15); // matches getTodayLocal mock
    d.setDate(d.getDate() - days);
    return d.toISOString().split('T')[0];
  }),
}));

vi.mock('../../../src/core/state', () => ({
  default: {
    setAccount: vi.fn(),
  },
}));

vi.mock('../../../src/services/common/accountMappingResolver', () => ({
  resolveAccountMapping: vi.fn(() =>
    Promise.resolve({
      monarchAccount: { id: 'monarch-1', displayName: 'Test Monarch Account' },
    }),
  ),
}));

vi.mock('../../../src/ui/components/progressDialog', () => ({
  showProgressDialog: vi.fn(),
}));

vi.mock('../../../src/ui/components/datePicker', () => ({
  showDatePickerWithOptionsPromise: vi.fn(),
}));

vi.mock('../../../src/core/integrationCapabilities', () => ({
  ACCOUNT_SETTINGS: {
    INCLUDE_PENDING_TRANSACTIONS: 'includePendingTransactions',
    CARDHOLDER_OWNER_MODE: 'cardholderOwnerMode',
    CARDHOLDER_TAG_MODE: 'cardholderTagMode',
  },
}));

vi.mock('../../../src/services/common/accountService', () => ({
  default: {
    getAccountData: vi.fn(() => ({
      includePendingTransactions: true,
      storeTransactionDetailsInNotes: false,
    })),
    updateAccountInList: vi.fn(),
    incrementSyncCount: vi.fn(() => 1),
    isReadyForLegacyCleanup: vi.fn(() => false),
    cleanupLegacyStorage: vi.fn(),
  },
}));

vi.mock('../../../src/services/common/creditLimitSync', () => ({
  syncCreditLimit: vi.fn(() => Promise.resolve({ success: true, message: '$5,000' })),
}));

vi.mock('../../../src/services/common/balanceUpload', () => ({
  applyBalanceSign: vi.fn((value, invert) => (invert ? value : -value)),
  executeBalanceUploadStep: vi.fn(() => Promise.resolve({ success: true, message: '$100.00', monarchBalance: -100 })),
}));

vi.mock('../../../src/services/common/transactionUpload', () => ({
  uploadTransactionsAndSaveRefs: vi.fn(() => Promise.resolve(true)),
  formatMonarchProcessingMessage: vi.fn(({ checks }) => `Monarch check ${checks}`),
  formatTransactionUploadMessage: vi.fn((s, p, d) => {
    const parts = [];
    if (s > 0) parts.push(`${s} settled`);
    if (p > 0) parts.push(`${p} pending`);
    if (parts.length === 0 && d > 0) return `${d} already uploaded`;
    if (parts.length === 0) return 'No new';
    const msg = parts.join(', ') + ' uploaded';
    return d > 0 ? `${msg} (${d} skipped)` : msg;
  }),
}));

vi.mock('../../../src/services/common/deduplication', () => ({
  filterDuplicateSettledTransactions: vi.fn((id, acct, txs) => ({
    newTransactions: txs,
    duplicateCount: 0,
  })),
  filterDuplicatePendingTransactions: vi.fn((id, acct, txs) => ({
    newTransactions: txs,
    duplicateCount: 0,
  })),
}));

vi.mock('../../../src/services/common/pendingReconciliation', () => ({
  collectMonarchPendingIds: vi.fn(() => new Set()),
  fetchMonarchPendingTransactions: vi.fn(() => Promise.reject(new Error('not mocked'))),
  reconcilePendingTransactions: vi.fn(() =>
    Promise.resolve({ success: true, settled: 0, cancelled: 0, failed: 0, noPendingTransactions: true }),
  ),
  separateAndDeduplicateTransactions: vi.fn(({ settled, pending }) =>
    Promise.resolve({
      settled,
      pending: pending.map((tx, i) => ({ ...tx, generatedId: `test-tx:${i}`, isPending: true })),
      duplicatesRemoved: 0,
      settledIdMap: new Map(),
      pendingIdMap: new Map(),
    }),
  ),
  formatReconciliationMessage: vi.fn(() => 'No pending transactions'),
}));

vi.mock('../../../src/utils/csv', () => ({
  convertToCSV: vi.fn(() => 'Date,Merchant\n2024-01-15,Amazon'),
  MONARCH_CSV_COLUMNS: [
    'Date',
    'Merchant',
    'Category',
    'Account',
    'Original Statement',
    'Notes',
    'Amount',
    'Tags',
    'Owner',
  ],
  MONARCH_CSV_COLUMNS_WITHOUT_ID: ['Date', 'Merchant'],
  buildMonarchTags: vi.fn(({ isPending, cardholderTag, ownerSyncPending, extraTags = [] } = {}) =>
    [isPending ? 'Pending' : null, ownerSyncPending ? 'pendingOwnerUpdate' : null, cardholderTag || null, ...extraTags]
      .filter(Boolean)
      .join(','),
  ),
  resolveNotesTransactionId: vi.fn(({ isPending, pendingId, txHashId, ownerSyncPending } = {}) => {
    if (isPending) return pendingId || txHashId || '';
    if (ownerSyncPending) return txHashId || pendingId || '';
    return '';
  }),
}));

// Cardholder support is opt-in per account and disabled by default, so the
// orchestrator tests exercise the path where no cardholder work happens.
vi.mock('../../../src/services/common/cardholders', () => ({
  syncCardholders: vi.fn(() => Promise.resolve({ cardholders: {}, shouldTag: false, shouldMapOwner: false })),
  applyCardholderFields: vi.fn((txs) => txs),
  collectOwnerAssignments: vi.fn(() => new Map()),
  // 'off' keeps the post-upload owner sync step out of the default workflow
  getOwnerMode: vi.fn(() => 'off'),
}));

vi.mock('../../../src/services/common/ownerSync', () => ({
  syncTransactionOwners: vi.fn(() =>
    Promise.resolve({
      success: true,
      updated: 0,
      alreadyOwned: 0,
      unmatched: 0,
      failed: 0,
      deferred: 0,
      error: null,
      noPendingOwners: true,
    }),
  ),
  buildOwnerResolver: vi.fn(() => () => null),
  formatOwnerSyncMessage: vi.fn(() => 'None pending'),
}));

vi.mock('../../../src/ui/components/cardholderSelector', () => ({
  showCardholderSelector: vi.fn(() => Promise.resolve(null)),
}));

// Get references to the mocked modules
import mockAccountService from '../../../src/services/common/accountService';
import { resolveAccountMapping } from '../../../src/services/common/accountMappingResolver';
import { getLastUpdateDate } from '../../../src/core/utils';
import { showProgressDialog } from '../../../src/ui/components/progressDialog';
import { showDatePickerWithOptionsPromise } from '../../../src/ui/components/datePicker';
import stateManager from '../../../src/core/state';
import * as transactionUploadModule from '../../../src/services/common/transactionUpload';
import * as creditLimitSyncModule from '../../../src/services/common/creditLimitSync';
import * as balanceUploadModule from '../../../src/services/common/balanceUpload';
import * as deduplicationModule from '../../../src/services/common/deduplication';

// ── Helpers ─────────────────────────────────────────────────

function createMockProgressDialog() {
  return {
    initSteps: vi.fn(),
    updateStepStatus: vi.fn(),
    updateProgress: vi.fn(),
    updateBalanceChange: vi.fn(),
    onCancel: vi.fn(),
    hideCancel: vi.fn(),
    showSummary: vi.fn(),
  };
}

function createMockHooks() {
  return {
    fetchTransactions: vi.fn(() =>
      Promise.resolve({
        settled: [{ date: '2024-01-15', description: 'Amazon', amount: 42.5, referenceNumber: 'REF1' }],
        pending: [],
        metadata: { statements: [], currentCycle: { settled: [] } },
      }),
    ),
    processTransactions: vi.fn((settled, pending) => ({
      settled: settled.map((tx) => ({
        date: tx.date,
        merchant: 'Amazon',
        originalStatement: tx.description,
        amount: -tx.amount,
        referenceNumber: tx.referenceNumber || '',
        isPending: false,
        pendingId: null,
        autoCategory: null,
      })),
      pending: pending.map((tx) => ({
        date: tx.date,
        merchant: tx.description,
        originalStatement: tx.description,
        amount: -tx.amount,
        referenceNumber: '',
        isPending: true,
        pendingId: tx.generatedId || null,
        autoCategory: null,
      })),
    })),
    getSettledRefId: vi.fn((tx) => tx.referenceNumber),
    getPendingRefId: vi.fn((tx) => tx.pendingId),
    resolveCategories: vi.fn((txs) =>
      Promise.resolve(txs.map((tx) => ({ ...tx, resolvedMonarchCategory: 'Shopping' }))),
    ),
    buildTransactionNotes: vi.fn(() => ''),
    getPendingIdFields: vi.fn((tx) => [tx.date, tx.description, String(tx.amount)]),
    getSettledAmount: vi.fn((tx) => -tx.amount),
    buildBalanceHistory: vi.fn(() => null),
  };
}

function createMockApi() {
  return {
    getCreditLimit: vi.fn(() => Promise.resolve(5000)),
    getBalance: vi.fn(() => Promise.resolve({ currentBalance: 100 })),
    getTransactions: vi.fn(),
  };
}

const defaultManifest = {
  id: 'test',
  displayName: 'Test',
  txIdPrefix: 'test-tx',
  capabilities: {
    hasTransactions: true,
    hasDeduplication: true,
    hasBalanceHistory: true,
    hasCreditLimit: true,
    hasHoldings: false,
    hasBalanceReconstruction: true,
    hasCategorization: true,
  },
};

// ── Tests ───────────────────────────────────────────────────

function createMockProgressDialogForPrepare() {
  return {
    initSteps: vi.fn(),
    updateStepStatus: vi.fn(),
    updateProgress: vi.fn(),
    updateBalanceChange: vi.fn(),
    onCancel: vi.fn(),
    hideCancel: vi.fn(),
    showSummary: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAccountService.getAccountData.mockReturnValue({
    includePendingTransactions: true,
    storeTransactionDetailsInNotes: false,
  });
});

describe('syncAccount', () => {
  it('should execute full sync workflow successfully', async () => {
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    const api = createMockApi();

    const result = await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    expect(result.success).toBe(true);
    expect(result.message).toContain('Balance uploaded');
    expect(progressDialog.initSteps).toHaveBeenCalled();
    expect(hooks.fetchTransactions).toHaveBeenCalled();
    expect(hooks.processTransactions).toHaveBeenCalled();
    expect(hooks.resolveCategories).toHaveBeenCalled();
    expect(progressDialog.showSummary).toHaveBeenCalledWith({ success: 1, failed: 0, total: 1 });
  });

  it('should leave the summary and Cancel button to the caller when finalize is false', async () => {
    const progressDialog = createMockProgressDialog();

    const result = await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks: createMockHooks(),
      api: createMockApi(),
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
      finalize: false,
    });

    expect(result.success).toBe(true);
    expect(progressDialog.showSummary).not.toHaveBeenCalled();
    expect(progressDialog.hideCancel).not.toHaveBeenCalled();
  });

  it('should also leave the dialog open when a non-finalized sync fails', async () => {
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    hooks.fetchTransactions = vi.fn(() => Promise.reject(new Error('Not signed in')));

    const result = await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api: createMockApi(),
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
      finalize: false,
    });

    expect(result.success).toBe(false);
    expect(progressDialog.updateProgress).toHaveBeenCalledWith(
      'acc-1',
      'error',
      expect.stringContaining('Not signed in'),
    );
    expect(progressDialog.showSummary).not.toHaveBeenCalled();
    expect(progressDialog.hideCancel).not.toHaveBeenCalled();
  });

  it('should refuse to sync an account another sync is already running for', async () => {
    const lockKey = 'test_sync_lock_acc-1';
    const heldLock = JSON.stringify({ token: 'other-tab', acquiredAt: Date.now() });
    globalThis.GM_getValue.mockImplementation((key, defaultValue) => (key === lockKey ? heldLock : defaultValue));
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();

    try {
      const result = await syncAccount({
        integrationId: 'test',
        manifest: defaultManifest,
        hooks,
        api: createMockApi(),
        account: { accountId: 'acc-1' },
        accountDisplayName: 'Test Card',
        monarchAccount: { id: 'monarch-1' },
        fromDate: '2024-01-01',
        progressDialog,
      });

      expect(result.success).toBe(false);
      expect(result.message).toMatch(/already running/);
      expect(hooks.fetchTransactions).not.toHaveBeenCalled();
      expect(progressDialog.updateProgress).toHaveBeenCalledWith(
        'acc-1',
        'error',
        expect.stringMatching(/^Failed: Another sync/),
      );
      // The other sync's lock is left alone
      expect(globalThis.GM_deleteValue).not.toHaveBeenCalledWith(lockKey);
    } finally {
      globalThis.GM_getValue.mockImplementation((key, defaultValue) => defaultValue);
    }
  });

  it('should release the sync lock when the sync finishes', async () => {
    const lockKey = 'test_sync_lock_acc-1';
    const store = new Map();
    globalThis.GM_getValue.mockImplementation((key, defaultValue) => (store.has(key) ? store.get(key) : defaultValue));
    globalThis.GM_setValue.mockImplementation((key, value) => store.set(key, value));
    globalThis.GM_deleteValue.mockImplementation((key) => store.delete(key));

    try {
      await syncAccount({
        integrationId: 'test',
        manifest: defaultManifest,
        hooks: createMockHooks(),
        api: createMockApi(),
        account: { accountId: 'acc-1' },
        accountDisplayName: 'Test Card',
        monarchAccount: { id: 'monarch-1' },
        fromDate: '2024-01-01',
        progressDialog: createMockProgressDialog(),
      });

      expect(globalThis.GM_setValue).toHaveBeenCalledWith(lockKey, expect.any(String));
      expect(store.has(lockKey)).toBe(false);
    } finally {
      globalThis.GM_getValue.mockImplementation((key, defaultValue) => defaultValue);
      globalThis.GM_setValue.mockImplementation(() => {});
      globalThis.GM_deleteValue.mockImplementation(() => Promise.resolve());
    }
  });

  it('should show Monarch processing progress on the transactions step', async () => {
    const { uploadTransactionsAndSaveRefs } = transactionUploadModule;
    uploadTransactionsAndSaveRefs.mockImplementationOnce(async ({ onProcessingUpdate }) => {
      onProcessingUpdate({ status: 'started', checks: 3, elapsedMs: 6_000 });
      return true;
    });
    const progressDialog = createMockProgressDialog();

    await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks: createMockHooks(),
      api: createMockApi(),
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    expect(progressDialog.updateStepStatus).toHaveBeenCalledWith(
      'acc-1',
      'transactions',
      'processing',
      'Monarch check 3',
    );
  });

  it('should build dedup refs carrying each transaction date and merchant', async () => {
    const { uploadTransactionsAndSaveRefs } = transactionUploadModule;
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    const api = createMockApi();

    await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    // Refs are records, not bare ID strings, so the stored dedup list carries the
    // real transaction date and merchant rather than a single batch-wide date.
    expect(uploadTransactionsAndSaveRefs).toHaveBeenCalledWith(
      expect.objectContaining({
        transactionRefs: [{ id: 'REF1', date: '2024-01-15', merchant: 'Amazon' }],
      }),
    );
  });

  it('should emit dedup refs newest-first, reversing the oldest-first fetch order', async () => {
    const { uploadTransactionsAndSaveRefs } = transactionUploadModule;
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    const api = createMockApi();

    // The fetchTransactions hook contract is oldest-first (it also drives CSV row
    // order), so the orchestrator reverses the refs for the newest-first dedup store.
    hooks.fetchTransactions.mockResolvedValue({
      settled: [
        { date: '2024-01-10', description: 'Oldest', amount: 10, referenceNumber: 'REF_OLD' },
        { date: '2024-01-15', description: 'Middle', amount: 20, referenceNumber: 'REF_MID' },
        { date: '2024-01-20', description: 'Newest', amount: 30, referenceNumber: 'REF_NEW' },
      ],
      pending: [],
      metadata: { statements: [], currentCycle: { settled: [] } },
    });

    await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    const { transactionRefs } = uploadTransactionsAndSaveRefs.mock.calls[0][0];
    expect(transactionRefs.map((r) => r.id)).toEqual(['REF_NEW', 'REF_MID', 'REF_OLD']);
  });

  it('should interleave settled and pending refs by date, not concatenate them', async () => {
    const { uploadTransactionsAndSaveRefs } = transactionUploadModule;
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    const api = createMockApi();

    // Regression: the refs used to be spread as [...settled, ...pending], which
    // left every settled entry above every pending one regardless of date — so a
    // days-old settled transaction outranked a newer pending one.
    hooks.fetchTransactions.mockResolvedValue({
      settled: [
        { date: '2024-01-10', description: 'Settled old', amount: 10, referenceNumber: 'S_OLD' },
        { date: '2024-01-20', description: 'Settled new', amount: 20, referenceNumber: 'S_NEW' },
      ],
      pending: [
        { date: '2024-01-15', description: 'Pending mid', amount: 30 },
        { date: '2024-01-25', description: 'Pending new', amount: 40 },
      ],
      metadata: { statements: [], currentCycle: { settled: [] } },
    });

    await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    const { transactionRefs } = uploadTransactionsAndSaveRefs.mock.calls[0][0];

    // One descending run overall, regardless of settled/pending origin
    const dates = transactionRefs.map((r) => r.date);
    expect(dates).toEqual([...dates].sort().reverse());

    // And specifically: the oldest settled entry must not outrank a newer pending
    const oldSettledIndex = transactionRefs.findIndex((r) => r.id === 'S_OLD');
    const newPendingIndex = transactionRefs.findIndex((r) => r.date === '2024-01-25');
    expect(newPendingIndex).toBeLessThan(oldSettledIndex);
  });

  it('should drop refs whose ID cannot be resolved', async () => {
    const { uploadTransactionsAndSaveRefs } = transactionUploadModule;
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    const api = createMockApi();

    hooks.fetchTransactions.mockResolvedValue({
      settled: [
        { date: '2024-01-10', description: 'No ref', amount: 10 },
        { date: '2024-01-15', description: 'Has ref', amount: 20, referenceNumber: 'REF_OK' },
      ],
      pending: [],
      metadata: { statements: [], currentCycle: { settled: [] } },
    });

    await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    const { transactionRefs } = uploadTransactionsAndSaveRefs.mock.calls[0][0];
    expect(transactionRefs.map((r) => r.id)).toEqual(['REF_OK']);
  });

  it('should skip credit limit step when capability is disabled', async () => {
    const { syncCreditLimit } = creditLimitSyncModule;
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    const api = createMockApi();

    const manifest = {
      ...defaultManifest,
      capabilities: { ...defaultManifest.capabilities, hasCreditLimit: false },
    };

    await syncAccount({
      integrationId: 'test',
      manifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    expect(syncCreditLimit).not.toHaveBeenCalled();
  });

  it('should skip transactions step when capability is disabled', async () => {
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    const api = createMockApi();

    const manifest = {
      ...defaultManifest,
      capabilities: { ...defaultManifest.capabilities, hasTransactions: false },
    };

    await syncAccount({
      integrationId: 'test',
      manifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    expect(hooks.fetchTransactions).not.toHaveBeenCalled();
  });

  it('should omit pending step from progress dialog when manifest has no txIdPrefix or getPendingIdFields hook', async () => {
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    delete hooks.getPendingIdFields;
    const api = createMockApi();

    const manifest = {
      ...defaultManifest,
      txIdPrefix: undefined,
    };

    await syncAccount({
      integrationId: 'test',
      manifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    expect(progressDialog.initSteps).toHaveBeenCalledWith('acc-1', [
      { key: 'creditLimit', name: 'Credit limit sync' },
      { key: 'download', name: 'Transaction download' },
      { key: 'balance', name: 'Balance upload' },
      { key: 'transactions', name: 'Transaction upload' },
    ]);
  });

  it('should handle sync errors gracefully', async () => {
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    hooks.fetchTransactions.mockRejectedValue(new Error('API Error'));
    const api = createMockApi();

    const result = await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    expect(result.success).toBe(false);
    expect(result.message).toBe('Transactions: API Error');
    expect(progressDialog.showSummary).toHaveBeenCalledWith({ success: 0, failed: 1, total: 1 });
  });

  it('should update sync metadata after successful sync', async () => {
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    const api = createMockApi();

    await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    expect(mockAccountService.updateAccountInList).toHaveBeenCalledWith('test', 'acc-1', {
      lastSyncDate: '2024-01-15',
    });
    expect(mockAccountService.incrementSyncCount).toHaveBeenCalledWith('test', 'acc-1');
  });

  it('should call buildBalanceHistory on firstSync with reconstructBalance', async () => {
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    hooks.buildBalanceHistory.mockReturnValue([{ date: '2024-01-10', amount: -50 }]);
    const api = createMockApi();

    await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      reconstructBalance: true,
      firstSync: true,
      progressDialog,
    });

    expect(hooks.buildBalanceHistory).toHaveBeenCalled();
  });

  describe('balance baseline for reconstruction', () => {
    const runSync = async ({ firstSync, accountData }) => {
      mockAccountService.getAccountData.mockReturnValue({ includePendingTransactions: true, ...accountData });
      const hooks = createMockHooks();
      hooks.buildBalanceHistory.mockReturnValue([{ date: '2024-02-01', amount: 100 }]);
      await syncAccount({
        integrationId: 'test',
        manifest: defaultManifest,
        hooks,
        api: createMockApi(),
        account: { accountId: 'acc-1' },
        accountDisplayName: 'Test Card',
        monarchAccount: { id: 'monarch-1' },
        fromDate: '2024-01-01',
        reconstructBalance: firstSync,
        firstSync,
        progressDialog: createMockProgressDialog(),
      });
      return hooks.buildBalanceHistory.mock.calls[0]?.[0];
    };

    it('passes no baseline on the first sync', async () => {
      const params = await runSync({
        firstSync: true,
        accountData: { lastSyncBalance: 500, lastSyncBalanceDate: '2024-01-05' },
      });
      expect(params.firstSync).toBe(true);
      expect(params.previousBalance).toBeNull();
    });

    it('passes the previous sync balance and its date on later syncs', async () => {
      const params = await runSync({
        firstSync: false,
        accountData: { invertBalance: true, lastSyncBalance: 500, lastSyncBalanceDate: '2024-01-05' },
      });
      expect(params.firstSync).toBe(false);
      expect(params.previousBalance).toEqual({ date: '2024-01-05', amount: 500 });
    });

    it('hands the hook the source sign, undoing the Monarch sign of the stored balance', async () => {
      const params = await runSync({
        firstSync: false,
        accountData: { invertBalance: false, lastSyncBalance: -500, lastSyncBalanceDate: '2024-01-05' },
      });
      expect(params.previousBalance).toEqual({ date: '2024-01-05', amount: 500 });
    });

    it.each([
      ['no stored balance', { lastSyncBalanceDate: '2024-01-05' }],
      ['no stored date (synced by an older version)', { lastSyncBalance: 500 }],
      ['a malformed date', { lastSyncBalance: 500, lastSyncBalanceDate: 'yesterday' }],
      ['a non-numeric balance', { lastSyncBalance: 'n/a', lastSyncBalanceDate: '2024-01-05' }],
    ])('passes no baseline when there is %s', async (_name, accountData) => {
      const params = await runSync({ firstSync: false, accountData });
      expect(params.previousBalance).toBeNull();
    });
  });

  it('should NOT call buildBalanceHistory on firstSync when reconstructBalance is false', async () => {
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    const api = createMockApi();

    await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      reconstructBalance: false,
      firstSync: true,
      progressDialog,
    });

    expect(hooks.buildBalanceHistory).not.toHaveBeenCalled();
  });

  it('should call buildBalanceHistory on subsequent sync when hook and metadata are available', async () => {
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    hooks.buildBalanceHistory.mockReturnValue([
      { date: '2024-01-14', amount: -80 },
      { date: '2024-01-15', amount: -100 },
    ]);
    const api = createMockApi();

    const { executeBalanceUploadStep } = balanceUploadModule;

    await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-10',
      reconstructBalance: false,
      firstSync: false,
      progressDialog,
    });

    expect(hooks.buildBalanceHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        currentBalance: 100,
        fromDate: '2024-01-10',
      }),
    );

    // Should pass reconstructBalance: true and the built history to balance upload
    expect(executeBalanceUploadStep).toHaveBeenCalledWith(
      expect.objectContaining({
        reconstructBalance: true,
        balanceHistory: expect.arrayContaining([expect.objectContaining({ date: '2024-01-14' })]),
      }),
    );
  });

  it('should NOT reconstruct on subsequent sync when buildBalanceHistory hook is missing', async () => {
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    hooks.buildBalanceHistory = undefined; // No reconstruction hook
    const api = createMockApi();

    const { executeBalanceUploadStep } = balanceUploadModule;

    await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-10',
      firstSync: false,
      progressDialog,
    });

    // Should pass reconstructBalance: false since no hook
    expect(executeBalanceUploadStep).toHaveBeenCalledWith(
      expect.objectContaining({
        reconstructBalance: false,
        balanceHistory: null,
      }),
    );
  });

  it('should handle all transactions being duplicates', async () => {
    const { filterDuplicateSettledTransactions } = deduplicationModule;
    filterDuplicateSettledTransactions.mockReturnValueOnce({ newTransactions: [], duplicateCount: 3 });

    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    const api = createMockApi();

    const result = await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    expect(result.success).toBe(true);
    // Transactions step was 'success' with duplicates message, not an error
    expect(progressDialog.updateStepStatus).toHaveBeenCalledWith(
      'acc-1',
      'transactions',
      'success',
      expect.any(String),
    );
  });

  it('shows the check in Monarch and the loading on the download row, and then reconciles', async () => {
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    fetchMonarchPendingTransactions.mockResolvedValueOnce({
      noPendingTransactions: true,
      monarchPendingTransactions: [],
    });
    hooks.fetchTransactions = vi.fn(async (_api, _id, _from, { onProgress }) => {
      onProgress('Loading orders...');
      return { settled: [], pending: [], metadata: {} };
    });

    await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api: createMockApi(),
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Account',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    const rows = progressDialog.updateStepStatus.mock.calls
      .map(([, ...row]) => row)
      .filter(([step]) => step !== 'creditLimit');
    expect(rows.slice(0, 5)).toEqual([
      ['download', 'processing', 'Checking Monarch...'],
      ['download', 'processing', 'Loading transactions...'],
      ['download', 'processing', 'Loading orders...'],
      ['download', 'success', ''],
      ['pending', 'success', 'No pending transactions'],
    ]);
  });

  it('shows a failed check in Monarch on the pending row once the download is over', async () => {
    const progressDialog = createMockProgressDialog();
    fetchMonarchPendingTransactions.mockRejectedValueOnce(new Error('Monarch is down'));

    await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks: createMockHooks(),
      api: createMockApi(),
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Account',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    const rows = progressDialog.updateStepStatus.mock.calls.map(([, ...row]) => row);
    const failed = rows.findIndex(([step, status]) => step === 'pending' && status === 'error');
    expect(rows[failed]).toEqual(['pending', 'error', 'Monarch is down']);
    expect(rows[failed - 1]).toEqual(['download', 'success', '']);
  });

  it('forwards fetchTransactions onProgress to the download step when pending is disabled', async () => {
    const progressDialog = createMockProgressDialog();
    const hooks = createMockHooks();
    hooks.getPendingIdFields = undefined;
    hooks.fetchTransactions = vi.fn(async (_api, _id, _from, { onProgress }) => {
      onProgress('Parsing statement 1 of 3...');
      return { settled: [], pending: [], metadata: {} };
    });
    const api = createMockApi();

    const result = await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Account',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    expect(result.success).toBe(true);
    expect(progressDialog.updateStepStatus).toHaveBeenCalledWith(
      'acc-1',
      'download',
      'processing',
      'Parsing statement 1 of 3...',
    );
  });
});

describe('prepareAndSyncAccount', () => {
  const prepareManifest = {
    ...defaultManifest,
    displayName: 'Test Integration',
    accountKeyName: 'testAccount',
    logoCloudinaryId: 'test-logo',
    accountCreateDefaults: {
      defaultType: 'credit',
      defaultSubtype: 'credit_card',
      accountType: 'credit',
    },
  };

  beforeEach(() => {
    const mockPD = createMockProgressDialogForPrepare();
    showProgressDialog.mockReturnValue(mockPD);
    getLastUpdateDate.mockReturnValue(null); // first sync by default
    showDatePickerWithOptionsPromise.mockResolvedValue({ date: '2024-01-01', reconstructBalance: true });
  });

  it('should set state manager before resolving mapping', async () => {
    const hooks = createMockHooks();
    hooks.buildAccountEntry = vi.fn((a) => ({ id: a.accountId }));
    const api = createMockApi();

    await prepareAndSyncAccount({
      integrationId: 'test',
      manifest: prepareManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
    });

    expect(stateManager.setAccount).toHaveBeenCalledWith('acc-1', 'Test Card');
  });

  it('should return skipped when mapping is skipped', async () => {
    resolveAccountMapping.mockResolvedValueOnce({ skipped: true });
    const hooks = createMockHooks();
    hooks.buildAccountEntry = vi.fn();
    const api = createMockApi();

    const result = await prepareAndSyncAccount({
      integrationId: 'test',
      manifest: prepareManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
    });

    expect(result).toEqual({ success: true, message: 'Skipped', skipped: true });
    expect(showProgressDialog).not.toHaveBeenCalled();
  });

  it('should return cancelled when mapping is cancelled', async () => {
    resolveAccountMapping.mockResolvedValueOnce({ cancelled: true });
    const hooks = createMockHooks();
    hooks.buildAccountEntry = vi.fn();
    const api = createMockApi();

    const result = await prepareAndSyncAccount({
      integrationId: 'test',
      manifest: prepareManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
    });

    expect(result).toEqual({ success: false, message: 'Cancelled' });
    expect(showProgressDialog).not.toHaveBeenCalled();
  });

  it('should show date picker on first sync', async () => {
    const hooks = createMockHooks();
    hooks.buildAccountEntry = vi.fn((a) => ({ id: a.accountId }));
    const api = createMockApi();

    await prepareAndSyncAccount({
      integrationId: 'test',
      manifest: prepareManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
    });

    expect(showDatePickerWithOptionsPromise).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('Test Card'),
      expect.objectContaining({ showReconstructCheckbox: true }),
    );
  });

  it('should return cancelled when date picker is cancelled', async () => {
    showDatePickerWithOptionsPromise.mockResolvedValueOnce(null);
    const hooks = createMockHooks();
    hooks.buildAccountEntry = vi.fn((a) => ({ id: a.accountId }));
    const api = createMockApi();

    const result = await prepareAndSyncAccount({
      integrationId: 'test',
      manifest: prepareManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
    });

    expect(result).toEqual({ success: false, message: 'Date selection cancelled' });
  });

  it('should call suggestStartDate hook on first sync when available', async () => {
    const hooks = createMockHooks();
    hooks.buildAccountEntry = vi.fn((a) => ({ id: a.accountId }));
    hooks.suggestStartDate = vi.fn(() => Promise.resolve({ date: '2023-10-01', description: 'test suggestion' }));
    const api = createMockApi();

    await prepareAndSyncAccount({
      integrationId: 'test',
      manifest: prepareManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
    });

    expect(hooks.suggestStartDate).toHaveBeenCalledWith(api, 'acc-1');
    expect(showDatePickerWithOptionsPromise).toHaveBeenCalledWith('2023-10-01', expect.any(String), expect.any(Object));
  });

  it('should use 90-day fallback when suggestStartDate returns null', async () => {
    const hooks = createMockHooks();
    hooks.buildAccountEntry = vi.fn((a) => ({ id: a.accountId }));
    hooks.suggestStartDate = vi.fn(() => Promise.resolve(null));
    const api = createMockApi();

    await prepareAndSyncAccount({
      integrationId: 'test',
      manifest: prepareManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
    });

    // Should have used a date ~90 days ago (not the hook's suggestion)
    const calledDate = showDatePickerWithOptionsPromise.mock.calls[0][0];
    expect(calledDate).toBeTruthy();
    expect(calledDate).not.toBe('2023-10-01');
  });

  it('should skip date picker on subsequent sync and use lookback', async () => {
    getLastUpdateDate.mockReturnValue('2024-01-10'); // not first sync
    const hooks = createMockHooks();
    hooks.buildAccountEntry = vi.fn((a) => ({ id: a.accountId }));
    const api = createMockApi();

    await prepareAndSyncAccount({
      integrationId: 'test',
      manifest: prepareManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
    });

    expect(showDatePickerWithOptionsPromise).not.toHaveBeenCalled();
  });

  it('should create progress dialog with manifest-driven title', async () => {
    const hooks = createMockHooks();
    hooks.buildAccountEntry = vi.fn((a) => ({ id: a.accountId }));
    const api = createMockApi();

    await prepareAndSyncAccount({
      integrationId: 'test',
      manifest: prepareManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
    });

    expect(showProgressDialog).toHaveBeenCalledWith(
      [expect.objectContaining({ key: 'acc-1', nickname: 'Test Card', name: 'Test Integration Upload' })],
      'Syncing Test Integration Data to Monarch Money',
    );
  });

  it('should pass buildAccountEntry hook to resolveAccountMapping', async () => {
    const hooks = createMockHooks();
    const mockBuildEntry = vi.fn((a) => ({ id: a.accountId }));
    hooks.buildAccountEntry = mockBuildEntry;
    const api = createMockApi();

    await prepareAndSyncAccount({
      integrationId: 'test',
      manifest: prepareManifest,
      hooks,
      api,
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
    });

    expect(resolveAccountMapping).toHaveBeenCalledWith(
      expect.objectContaining({
        buildAccountEntry: mockBuildEntry,
      }),
    );
  });
});

describe('prepareAccountForSync', () => {
  const manifest = { ...defaultManifest, displayName: 'Test Integration', accountKeyName: 'testAccount' };
  const params = (hooks) => ({
    integrationId: 'test',
    manifest,
    hooks,
    api: createMockApi(),
    account: { accountId: 'acc-1' },
    accountDisplayName: 'Test Card',
  });

  beforeEach(() => {
    getLastUpdateDate.mockReturnValue(null);
    resolveAccountMapping.mockResolvedValue({ monarchAccount: { id: 'monarch-1' } });
    showDatePickerWithOptionsPromise.mockResolvedValue({ date: '2024-02-01', reconstructBalance: false });
  });

  it('returns the mapping and the chosen date without showing a progress dialog', async () => {
    const hooks = createMockHooks();
    const result = await prepareAccountForSync(params(hooks));
    expect(result).toEqual({
      prepared: {
        account: { accountId: 'acc-1' },
        accountDisplayName: 'Test Card',
        monarchAccount: { id: 'monarch-1' },
        fromDate: '2024-02-01',
        reconstructBalance: false,
        firstSync: true,
      },
    });
    expect(showProgressDialog).not.toHaveBeenCalled();
  });

  it('offers the suggested start date in the date picker', async () => {
    const hooks = { ...createMockHooks(), suggestStartDate: vi.fn().mockResolvedValue({ date: '2021-06-01' }) };
    await prepareAccountForSync(params(hooks));
    expect(showDatePickerWithOptionsPromise).toHaveBeenCalledWith(
      '2021-06-01',
      expect.stringContaining('Test Card'),
      expect.any(Object),
    );
  });

  it('does not ask for a date the integration is sure about', async () => {
    const hooks = {
      ...createMockHooks(),
      suggestStartDate: vi.fn().mockResolvedValue({ date: '2021-06-01', confirmed: true }),
    };
    expect((await prepareAccountForSync(params(hooks))).prepared).toMatchObject({
      fromDate: '2021-06-01',
      reconstructBalance: true,
      firstSync: true,
    });
    expect(showDatePickerWithOptionsPromise).not.toHaveBeenCalled();
  });

  it('reports skipped and cancelled mappings and a cancelled date picker', async () => {
    resolveAccountMapping.mockResolvedValueOnce({ skipped: true });
    expect(await prepareAccountForSync(params(createMockHooks()))).toEqual({ skipped: true });

    resolveAccountMapping.mockResolvedValueOnce({ cancelled: true });
    expect(await prepareAccountForSync(params(createMockHooks()))).toEqual({ cancelled: true, message: 'Cancelled' });

    showDatePickerWithOptionsPromise.mockResolvedValueOnce(null);
    expect(await prepareAccountForSync(params(createMockHooks()))).toEqual({
      cancelled: true,
      message: 'Date selection cancelled',
    });
  });

  it('shows a busy overlay while the start date is looked up and removes it before the date picker', async () => {
    let duringLookup = null;
    let duringPicker = 'unset';
    const hooks = {
      ...createMockHooks(),
      suggestStartDate: vi.fn(async () => {
        duringLookup = document.getElementById('busy-overlay-message')?.textContent ?? null;
        return { date: '2021-06-01' };
      }),
    };
    showDatePickerWithOptionsPromise.mockImplementationOnce(async () => {
      duringPicker = document.getElementById('busy-overlay');
      return { date: '2021-06-01', reconstructBalance: false };
    });

    await prepareAccountForSync(params(hooks));

    expect(duringLookup).toBe('Looking up the first transaction date for "Test Card"...');
    expect(duringPicker).toBeNull();
  });

  it('removes the busy overlay when the start date lookup throws', async () => {
    const hooks = { ...createMockHooks(), suggestStartDate: vi.fn(() => Promise.reject(new Error('portal down'))) };
    await expect(prepareAccountForSync(params(hooks))).rejects.toThrow('portal down');
    expect(document.getElementById('busy-overlay')).toBeNull();
  });

  it('shows no overlay for integrations without a start date hook', async () => {
    await prepareAccountForSync(params(createMockHooks()));
    expect(document.getElementById('busy-overlay')).toBeNull();
  });

  it('skips the date picker for accounts that already synced', async () => {
    getLastUpdateDate.mockReturnValue('2024-03-01');
    const result = await prepareAccountForSync(params(createMockHooks()));
    expect(showDatePickerWithOptionsPromise).not.toHaveBeenCalled();
    expect(result.prepared.firstSync).toBe(false);
  });

  it('forwards transaction tags to buildMonarchTags when generating CSV', async () => {
    const hooks = {
      ...createMockHooks(),
      processTransactions: vi.fn(() => ({
        settled: [
          {
            date: '2024-01-15',
            merchant: 'Sample ETF',
            amount: -100,
            referenceNumber: 'ref-usd-1',
            isPending: false,
            tags: ['USD'],
          },
        ],
        pending: [],
      })),
    };
    const { buildMonarchTags } = await import('../../../src/utils/csv');
    buildMonarchTags.mockClear();

    await syncAccount({
      integrationId: 'test',
      manifest: defaultManifest,
      hooks,
      api: createMockApi(),
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Card',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog: createMockProgressDialog(),
    });

    expect(buildMonarchTags).toHaveBeenCalledWith(
      expect.objectContaining({
        isPending: false,
        extraTags: ['USD'],
      }),
    );
  });
});
