/**
 * Tests for the opt-in holdings step in the sync orchestrator: it runs after
 * transactions and before the balance upload, only for integrations that
 * declare holdings and supply the hooks.
 */

import { syncAccount } from '../../../src/services/common/syncOrchestrator';
import accountService from '../../../src/services/common/accountService';
import { executeBalanceUploadStep } from '../../../src/services/common/balanceUpload';
import { executeHoldingsStep } from '../../../src/services/common/holdingsStep';

vi.mock('../../../src/services/common/holdingsStep', async (importOriginal) => ({
  ...(await importOriginal()),
  executeHoldingsStep: vi.fn(async () => ({ success: true })),
}));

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

const createProgressDialog = () => ({
  initSteps: vi.fn(),
  updateStepStatus: vi.fn(),
  updateProgress: vi.fn(),
  updateBalanceChange: vi.fn(),
  onCancel: vi.fn(),
  hideCancel: vi.fn(),
  showSummary: vi.fn(),
});

const baseHooks = () => ({
  fetchTransactions: vi.fn(async () => ({ settled: [], pending: [], metadata: {} })),
  processTransactions: vi.fn(() => ({ settled: [], pending: [] })),
  getSettledRefId: vi.fn(() => ''),
  getPendingRefId: vi.fn(() => ''),
  resolveCategories: vi.fn(async (txs) => txs),
  buildTransactionNotes: vi.fn(() => ''),
});

async function run({ hasHoldings, hooks }) {
  const progressDialog = createProgressDialog();
  const result = await syncAccount({
    integrationId: 'test',
    manifest: { id: 'test', capabilities: { hasTransactions: true, hasHoldings } },
    hooks,
    api: { getBalance: vi.fn(async () => ({ currentBalance: 100 })) },
    account: { accountId: 'acc-1' },
    accountDisplayName: 'Test',
    monarchAccount: { id: 'monarch-1' },
    fromDate: '2024-01-01',
    progressDialog,
  });
  const stepKeys = progressDialog.initSteps.mock.calls[0][1].map((step) => step.key);
  return { result, stepKeys };
}

beforeEach(() => {
  vi.clearAllMocks();
  accountService.getAccountData.mockReturnValue({ lastSyncDate: '2024-01-10', uploadedTransactions: [] });
});

describe('orchestrator holdings step', () => {
  it('runs after the balance upload and transactions when enabled', async () => {
    const hooks = { ...baseHooks(), fetchPositions: vi.fn(), holdingsHooks: {} };
    const { result, stepKeys } = await run({ hasHoldings: true, hooks });

    expect(result.success).toBe(true);
    expect(stepKeys).toEqual(['download', 'balance', 'transactions', 'holdings']);
    expect(executeHoldingsStep).toHaveBeenCalledWith(
      expect.objectContaining({
        integrationId: 'test',
        accountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        hooks,
        monarchAccount: expect.objectContaining({ id: 'monarch-1' }),
      }),
    );
    expect(executeBalanceUploadStep.mock.invocationCallOrder[0]).toBeLessThan(
      executeHoldingsStep.mock.invocationCallOrder[0],
    );
  });

  it('is left out without the capability', async () => {
    const hooks = { ...baseHooks(), fetchPositions: vi.fn(), holdingsHooks: {} };
    const { stepKeys } = await run({ hasHoldings: false, hooks });
    expect(stepKeys).not.toContain('holdings');
    expect(executeHoldingsStep).not.toHaveBeenCalled();
  });

  it('is left out without the hooks', async () => {
    const { stepKeys } = await run({ hasHoldings: true, hooks: baseHooks() });
    expect(stepKeys).not.toContain('holdings');
    expect(executeHoldingsStep).not.toHaveBeenCalled();
  });
});
