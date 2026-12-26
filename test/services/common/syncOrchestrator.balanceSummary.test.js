/**
 * Tests for the balance change summary inputs the sync orchestrator passes to
 * the balance upload step: the summary type, from the Monarch account type the
 * manifest creates the account as, and the count of transactions this sync uploaded.
 */

import { syncAccount } from '../../../src/services/common/syncOrchestrator';
import accountService from '../../../src/services/common/accountService';
import { executeBalanceUploadStep } from '../../../src/services/common/balanceUpload';

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
  getTodayLocal: vi.fn(() => '2024-01-15'),
  getLastUpdateDate: vi.fn(() => '2024-01-10'),
  calculateFromDateWithLookback: vi.fn(() => '2024-01-01'),
  formatDaysAgoLocal: vi.fn(() => '2024-01-01'),
  computeExtendedFromDate: vi.fn((from) => from),
  formatDate: vi.fn((d) => d.toISOString().split('T')[0]),
}));

vi.mock('../../../src/api/monarch', () => ({ default: {} }));
vi.mock('../../../src/core/state', () => ({ default: { setAccount: vi.fn() } }));
vi.mock('../../../src/core/integrationCapabilities', () => ({
  ACCOUNT_SETTINGS: {
    INCLUDE_PENDING_TRANSACTIONS: 'includePendingTransactions',
    CARDHOLDER_OWNER_MODE: 'cardholderOwnerMode',
    CARDHOLDER_TAG_MODE: 'cardholderTagMode',
  },
}));
vi.mock('../../../src/services/common/accountService', () => ({
  default: {
    getAccountData: vi.fn(),
    updateAccountInList: vi.fn(),
    incrementSyncCount: vi.fn(() => 1),
    isReadyForLegacyCleanup: vi.fn(() => false),
    cleanupLegacyStorage: vi.fn(),
  },
}));
vi.mock('../../../src/services/common/accountMappingResolver', () => ({ resolveAccountMapping: vi.fn() }));
vi.mock('../../../src/services/common/creditLimitSync', () => ({ syncCreditLimit: vi.fn() }));
vi.mock('../../../src/services/common/balanceUpload', () => ({
  executeBalanceUploadStep: vi.fn(() => Promise.resolve({ success: true })),
}));
vi.mock('../../../src/services/common/transactionUpload', () => ({
  uploadTransactionsAndSaveRefs: vi.fn(() => Promise.resolve(true)),
  formatTransactionUploadMessage: vi.fn((settled) => (settled > 0 ? `${settled} settled uploaded` : 'No new')),
  formatMonarchProcessingMessage: vi.fn(() => ''),
}));
vi.mock('../../../src/services/common/deduplication', () => ({
  filterDuplicateSettledTransactions: vi.fn((i, a, txs) => ({ newTransactions: txs, duplicateCount: 0 })),
  filterDuplicatePendingTransactions: vi.fn((i, a, txs) => ({ newTransactions: txs, duplicateCount: 0 })),
}));
vi.mock('../../../src/services/common/pendingReconciliation', () => ({
  collectMonarchPendingIds: vi.fn(() => new Set()),
  fetchMonarchPendingTransactions: vi.fn(),
  reconcileFetchedPendingTransactions: vi.fn(),
  separateAndDeduplicateTransactions: vi.fn(),
  formatReconciliationMessage: vi.fn(),
}));
vi.mock('../../../src/utils/csv', () => ({
  convertToCSV: vi.fn(() => 'Date,Merchant\n2024-01-14,Store'),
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
  buildMonarchTags: vi.fn(() => ''),
}));
vi.mock('../../../src/ui/components/progressDialog', () => ({ showProgressDialog: vi.fn() }));
vi.mock('../../../src/ui/components/datePicker', () => ({ showDatePickerWithOptionsPromise: vi.fn() }));
vi.mock('../../../src/ui/components/cardholderSelector', () => ({ showCardholderSelector: vi.fn() }));
vi.mock('../../../src/services/common/cardholders', () => ({
  syncCardholders: vi.fn(),
  applyCardholderFields: vi.fn((txs) => txs),
  collectOwnerAssignments: vi.fn(() => new Map()),
  getOwnerMode: vi.fn(() => 'off'),
}));

const tx = (ref) => ({ date: '2024-01-14', merchant: 'Store', amount: -10, referenceNumber: ref });

const createProgressDialog = () => ({
  initSteps: vi.fn(),
  updateStepStatus: vi.fn(),
  updateProgress: vi.fn(),
  updateBalanceChange: vi.fn(),
  onCancel: vi.fn(),
  hideCancel: vi.fn(),
  showSummary: vi.fn(),
});

const createHooks = (settled) => ({
  fetchTransactions: vi.fn(() => Promise.resolve({ settled, pending: [], metadata: {} })),
  processTransactions: vi.fn((s) => ({ settled: s.map((t) => ({ ...t, isPending: false })), pending: [] })),
  getSettledRefId: vi.fn((t) => t.referenceNumber),
  getPendingRefId: vi.fn(() => ''),
  resolveCategories: vi.fn((txs) => Promise.resolve(txs)),
  buildTransactionNotes: vi.fn(() => ''),
});

async function run({
  manifest,
  settled = [],
  account = { accountId: 'acc-1' },
  progressDialog = createProgressDialog(),
  api = { getBalance: vi.fn(() => Promise.resolve({ currentBalance: 100 })) },
}) {
  await syncAccount({
    integrationId: 'test',
    manifest: {
      id: 'test',
      displayName: 'Test',
      ...manifest,
      capabilities: { hasTransactions: true, hasCreditLimit: false, ...manifest.capabilities },
    },
    hooks: createHooks(settled),
    api,
    account,
    accountDisplayName: 'Test Account',
    monarchAccount: { id: 'monarch-1' },
    fromDate: '2024-01-01',
    progressDialog,
  });
  return executeBalanceUploadStep.mock.calls[0][0];
}

beforeEach(() => {
  vi.clearAllMocks();
  accountService.getAccountData.mockReturnValue({ lastSyncDate: '2024-01-10', uploadedTransactions: [] });
});

describe('orchestrator balance change summary', () => {
  it('summarizes a brokerage account as an investment', async () => {
    const params = await run({ manifest: { accountCreateDefaults: { accountType: 'brokerage' } } });

    expect(params.summaryAccountType).toBe('investment');
  });

  it('summarizes a credit card account as credit', async () => {
    const params = await run({ manifest: { accountCreateDefaults: { accountType: 'credit' } } });

    expect(params.summaryAccountType).toBe('credit');
  });

  it('resolves the type per account for mixed-type integrations', async () => {
    const manifest = {
      accountCreateDefaults: { accountType: 'credit' },
      accountDefaultsForAccount: (account) => ({
        accountCreateDefaults: { accountType: account.kind === 'chequing' ? 'depository' : 'credit' },
      }),
    };

    expect((await run({ manifest, account: { accountId: 'acc-1', kind: 'chequing' } })).summaryAccountType).toBe(
      'cash',
    );
    vi.clearAllMocks();
    expect((await run({ manifest, account: { accountId: 'acc-2', kind: 'card' } })).summaryAccountType).toBe('credit');
  });

  it('falls back to the manifest defaults when the per-account hook returns none', async () => {
    const params = await run({
      manifest: { accountCreateDefaults: { accountType: 'brokerage' }, accountDefaultsForAccount: () => ({}) },
    });

    expect(params.summaryAccountType).toBe('investment');
  });

  it('summarizes an account with no declared type as cash', async () => {
    const params = await run({ manifest: {} });

    expect(params.summaryAccountType).toBe('cash');
  });

  describe('transaction count', () => {
    const balanceChange = { newBalance: -100, accountType: 'cash' };
    const runWithCount = async (options) => {
      executeBalanceUploadStep.mockResolvedValueOnce({ success: true, balanceChange });
      const progressDialog = createProgressDialog();
      await run({ manifest: {}, progressDialog, ...options });
      return progressDialog;
    };

    it('reports the change again with the number of transactions uploaded', async () => {
      const progressDialog = await runWithCount({ settled: [tx('R-1'), tx('R-2')] });

      expect(progressDialog.updateBalanceChange).toHaveBeenCalledWith('acc-1', {
        ...balanceChange,
        transactionCount: 2,
      });
    });

    it('reports zero when there were no new transactions', async () => {
      const progressDialog = await runWithCount({ settled: [] });

      expect(progressDialog.updateBalanceChange).toHaveBeenCalledWith('acc-1', {
        ...balanceChange,
        transactionCount: 0,
      });
    });

    it('adds no count for an integration without transactions', async () => {
      const progressDialog = await runWithCount({ manifest: { capabilities: { hasTransactions: false } } });

      expect(progressDialog.updateBalanceChange).not.toHaveBeenCalled();
    });

    it('adds no count when the balance upload reported no change', async () => {
      const progressDialog = createProgressDialog();
      await run({ manifest: {}, settled: [tx('R-1')], progressDialog });

      expect(progressDialog.updateBalanceChange).not.toHaveBeenCalled();
    });
  });

  it('puts the transactions step back to waiting while the balance uploads', async () => {
    const progressDialog = createProgressDialog();
    await run({ manifest: {}, settled: [tx('R-1')], progressDialog });

    const calls = progressDialog.updateStepStatus.mock.calls;
    const waiting = calls.findIndex(([, key, status]) => key === 'transactions' && status === 'pending');
    const balanceStarts = calls.findIndex(([, key, status]) => key === 'balance' && status === 'processing');
    expect(waiting).toBeGreaterThanOrEqual(0);
    expect(waiting).toBeLessThan(balanceStarts);
  });

  it('uploads no balance when the source has none', async () => {
    const params = await run({ manifest: {}, api: { getBalance: vi.fn(async () => ({ currentBalance: null })) } });
    expect(params.currentBalance).toBeNull();
  });

  it('stops before the balance upload when the sync was cancelled', async () => {
    const progressDialog = { ...createProgressDialog(), onCancel: vi.fn((cancel) => cancel()) };
    await syncAccount({
      integrationId: 'test',
      manifest: { id: 'test', displayName: 'Test', capabilities: { hasTransactions: false } },
      hooks: createHooks([]),
      api: { getBalance: vi.fn() },
      account: { accountId: 'acc-1' },
      accountDisplayName: 'Test Account',
      monarchAccount: { id: 'monarch-1' },
      fromDate: '2024-01-01',
      progressDialog,
    });

    expect(executeBalanceUploadStep).not.toHaveBeenCalled();
    expect(progressDialog.updateProgress).toHaveBeenCalledWith('acc-1', 'error', 'Cancelled');
  });

  it('uploads the balance before any transaction', async () => {
    const { uploadTransactionsAndSaveRefs } = await import('../../../src/services/common/transactionUpload');
    await run({ manifest: {}, settled: [tx('R-1')] });

    expect(executeBalanceUploadStep.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(uploadTransactionsAndSaveRefs).mock.invocationCallOrder[0],
    );
  });
});
