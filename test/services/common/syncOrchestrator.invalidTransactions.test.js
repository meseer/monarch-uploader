/**
 * Tests for invalid source transactions in the sync orchestrator.
 *
 * A fetch hook may report transactions it could not validate in `invalid`. The
 * orchestrator must skip them (never upload them or mark them as uploaded),
 * report them in the progress dialog, keep syncing, and hold `lastSyncDate`
 * back so the next sync fetches them again.
 */

import { syncAccount } from '../../../src/services/common/syncOrchestrator';
import accountService from '../../../src/services/common/accountService';
import { uploadTransactionsAndSaveRefs } from '../../../src/services/common/transactionUpload';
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

const VALID_TX = { date: '2024-01-14', merchant: 'Store', amount: -10, referenceNumber: 'R-OK' };
const INVALID_TX = {
  id: 'R-BAD',
  date: '2024-01-12',
  description: 'NO FRILLS',
  amount: 73.32,
  reasons: ['Unknown debit/credit indicator (missing)'],
};

const createProgressDialog = () => ({
  initSteps: vi.fn(),
  updateStepStatus: vi.fn(),
  updateProgress: vi.fn(),
  updateBalanceChange: vi.fn(),
  onCancel: vi.fn(),
  hideCancel: vi.fn(),
  showSummary: vi.fn(),
});

const createHooks = (fetchResult) => ({
  fetchTransactions: vi.fn(() => Promise.resolve(fetchResult)),
  processTransactions: vi.fn((settled) => ({
    settled: settled.map((tx) => ({ ...tx, isPending: false })),
    pending: [],
  })),
  getSettledRefId: vi.fn((tx) => tx.referenceNumber),
  getPendingRefId: vi.fn(() => ''),
  resolveCategories: vi.fn((txs) => Promise.resolve(txs)),
  buildTransactionNotes: vi.fn(() => ''),
});

const manifest = {
  id: 'test',
  displayName: 'Test',
  capabilities: { hasTransactions: true, hasCreditLimit: false, hasCardholders: false },
};

async function run(fetchResult) {
  const progressDialog = createProgressDialog();
  const result = await syncAccount({
    integrationId: 'test',
    manifest,
    hooks: createHooks(fetchResult),
    api: { getBalance: vi.fn(() => Promise.resolve({ currentBalance: 0 })) },
    account: { accountId: 'acc-1' },
    accountDisplayName: 'Test Card',
    monarchAccount: { id: 'monarch-1' },
    fromDate: '2024-01-01',
    progressDialog,
  });
  const transactionStatuses = progressDialog.updateStepStatus.mock.calls.filter(([, step]) => step === 'transactions');
  return { result, progressDialog, finalTransactionStatus: transactionStatuses.at(-1) };
}

beforeEach(() => {
  vi.clearAllMocks();
  accountService.getAccountData.mockReturnValue({ lastSyncDate: '2024-01-10', uploadedTransactions: [] });
});

describe('orchestrator handling of invalid source transactions', () => {
  it('uploads valid transactions, skips invalid ones, and keeps syncing', async () => {
    const { result, finalTransactionStatus } = await run({
      settled: [VALID_TX],
      pending: [],
      metadata: {},
      invalid: [INVALID_TX],
    });

    expect(result.success).toBe(true);
    expect(result.message).toContain('1 invalid transaction skipped');
    expect(uploadTransactionsAndSaveRefs).toHaveBeenCalledTimes(1);
    const { transactionRefs } = uploadTransactionsAndSaveRefs.mock.calls[0][0];
    expect(transactionRefs.map((ref) => ref.id)).toEqual(['R-OK']);
    expect(executeBalanceUploadStep).toHaveBeenCalled();

    const [, , status, message] = finalTransactionStatus;
    expect(status).toBe('error');
    expect(message).toContain('1 settled uploaded');
    expect(message).toContain('1 transaction skipped, will retry next sync');
    expect(message).toContain('2024-01-12 · NO FRILLS · $73.32: Unknown debit/credit indicator (missing)');
  });

  it('holds lastSyncDate at the earliest invalid transaction date', async () => {
    await run({ settled: [VALID_TX], pending: [], metadata: {}, invalid: [INVALID_TX] });

    expect(accountService.updateAccountInList).toHaveBeenCalledWith('test', 'acc-1', { lastSyncDate: '2024-01-12' });
  });

  it('keeps the previous lastSyncDate when an invalid transaction has no date', async () => {
    await run({ settled: [], pending: [], metadata: {}, invalid: [{ reasons: ['Unreadable transaction record'] }] });

    expect(accountService.updateAccountInList).toHaveBeenCalledWith('test', 'acc-1', { lastSyncDate: '2024-01-10' });
  });

  it('reports invalid transactions even when nothing valid is new', async () => {
    const { finalTransactionStatus } = await run({
      settled: [],
      pending: [],
      metadata: {},
      invalid: [INVALID_TX],
    });

    expect(uploadTransactionsAndSaveRefs).not.toHaveBeenCalled();
    expect(finalTransactionStatus[2]).toBe('error');
    expect(finalTransactionStatus[3]).toMatch(/^No new\n1 transaction skipped/);
  });

  it('behaves as before when the hook reports no invalid transactions', async () => {
    const { result, finalTransactionStatus } = await run({ settled: [VALID_TX], pending: [], metadata: {} });

    expect(result.message).not.toContain('invalid');
    expect(finalTransactionStatus.slice(2)).toEqual(['success', '1 settled uploaded']);
    expect(accountService.updateAccountInList).toHaveBeenCalledWith('test', 'acc-1', { lastSyncDate: '2024-01-15' });
  });
});
