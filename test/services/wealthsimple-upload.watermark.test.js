/**
 * Tests for the Wealthsimple lastSyncDate watermark: it moves only when the
 * transaction step succeeded, so a failed window is retried by the next sync.
 */

import { uploadAllWealthsimpleAccountsToMonarch } from '../../src/services/wealthsimple-upload';
import * as accountService from '../../src/services/wealthsimple/account';
import wealthsimpleApi from '../../src/api/wealthsimple';
import { showProgressDialog } from '../../src/ui/components/progressDialog';
import { accountNeedsBalanceReconstruction } from '../../src/services/wealthsimple/balance';

// Mock dependencies
vi.mock('../../src/ui/toast');
vi.mock('../../src/services/wealthsimple/account');
vi.mock('../../src/api/wealthsimple');
vi.mock('../../src/ui/components/progressDialog');
vi.mock('../../src/services/wealthsimple/balance', () => ({
  getDefaultDateRange: vi.fn(() => ({
    fromDate: '2025-10-05',
    toDate: '2026-01-03',
  })),
  extractDateFromISO: vi.fn((date) => date),
  accountNeedsBalanceReconstruction: vi.fn(() => false),
  calculateCheckpointDate: vi.fn(() => '2025-12-31'),
  getBalanceAtDate: vi.fn(() => 0),
  reconstructBalanceFromTransactions: vi.fn(() => []),
}));
vi.mock('../../src/services/wealthsimple/positions', () => ({
  isInvestmentAccount: vi.fn(() => false), // Default to non-investment to simplify tests
  processAccountPositions: vi.fn(() => Promise.resolve({ success: true, positionsProcessed: 0 })),
  processCashPositions: vi.fn(() => Promise.resolve({ success: true, cashSynced: 0, cashSkipped: 0 })),
}));
vi.mock('../../src/services/wealthsimple/transactions', () => ({
  fetchAndProcessTransactions: vi.fn(() => Promise.resolve([])),
  reconcilePendingTransactions: vi.fn(() => Promise.resolve({ success: true, deleted: 0, pending: 0 })),
  formatReconciliationMessage: vi.fn(() => 'No changes'),
}));
vi.mock('../../src/core/utils', () => ({
  debugLog: vi.fn(),
  getDefaultLookbackDays: vi.fn(() => 2),
  getTodayLocal: vi.fn(() => '2026-01-03'),
}));

const mockProgressDialog = {
  updateProgress: vi.fn(),
  showSummary: vi.fn(),
  showError: vi.fn(),
  hideCancel: vi.fn(),
  close: vi.fn(),
  onCancel: vi.fn(),
  isCancelled: vi.fn(() => false),
  initSteps: vi.fn(),
  updateStepStatus: vi.fn(),
  updateBalanceChange: vi.fn(),
};

const ACCOUNT = {
  wealthsimpleAccount: { id: 'acc-1', nickname: 'Cash', type: 'CASH' },
  syncEnabled: true,
  lastSyncDate: '2025-12-20',
};

async function sync({ fetchTransactions = async () => [], uploadResult = { success: true, synced: 1, skipped: 0 }, balanceSuccess = true } = {}) {
  accountService.syncAccountListWithAPI.mockResolvedValue([ACCOUNT]);
  wealthsimpleApi.fetchAccountBalances.mockResolvedValue({
    success: true,
    balances: new Map([['acc-1', { amount: 1100, currency: 'CAD' }]]),
  });
  wealthsimpleApi.fetchTransactions.mockImplementation(fetchTransactions);
  accountService.resolveWealthsimpleAccountMapping.mockResolvedValue({ id: 'monarch-1', displayName: 'Mapped' });
  accountService.uploadWealthsimpleBalance.mockResolvedValue(balanceSuccess);
  accountService.uploadWealthsimpleTransactions.mockResolvedValue(uploadResult);
  accountService.getAccountData.mockReturnValue(ACCOUNT);

  await uploadAllWealthsimpleAccountsToMonarch();

  // The post-sync update is the call that writes the balance baseline
  return accountService.updateAccountInList.mock.calls
    .map(([, fields]) => fields)
    .find((fields) => 'lastSyncBalance' in fields);
}

beforeEach(() => {
  vi.clearAllMocks();
  showProgressDialog.mockReturnValue(mockProgressDialog);
  accountNeedsBalanceReconstruction.mockReturnValue(false);
});

describe('Wealthsimple lastSyncDate watermark', () => {
  it('moves lastSyncDate to the end of the window after a successful sync', async () => {
    const update = await sync({
      fetchTransactions: async () => [],
      uploadResult: { success: true, synced: 2, skipped: 0 },
    });

    expect(update).toMatchObject({ lastSyncDate: '2026-01-03', lastSyncBalance: 1100 });
  });

  it('keeps lastSyncDate when the transaction upload fails', async () => {
    const update = await sync({
      fetchTransactions: async () => [],
      uploadResult: { success: false, error: 'CSV upload failed' },
    });

    expect(update).toMatchObject({ lastSyncBalance: 1100, lastSyncBalanceDate: '2026-01-03' });
    expect(update).not.toHaveProperty('lastSyncDate');
  });

  it('keeps lastSyncDate and skips the upload when transactions cannot be fetched', async () => {
    const update = await sync({
      fetchTransactions: async () => { throw new Error('Network down'); },
      uploadResult: { success: true, synced: 0, skipped: 0 },
    });

    expect(accountService.uploadWealthsimpleTransactions).not.toHaveBeenCalled();
    expect(mockProgressDialog.updateStepStatus).toHaveBeenCalledWith('acc-1', 'transactions', 'error', 'Network down');
    expect(update).not.toHaveProperty('lastSyncDate');
  });
});

describe('Wealthsimple step order', () => {
  it('uploads the balance before any transaction', async () => {
    await sync();

    expect(accountService.uploadWealthsimpleBalance.mock.invocationCallOrder[0])
      .toBeLessThan(accountService.uploadWealthsimpleTransactions.mock.invocationCallOrder[0]);
  });

  it('puts the transactions step back to waiting while the balance uploads', async () => {
    await sync();

    const calls = mockProgressDialog.updateStepStatus.mock.calls;
    const waiting = calls.findIndex(([, key, status]) => key === 'transactions' && status === 'pending');
    const balanceStarts = calls.findIndex(([, key, status]) => key === 'balance' && status === 'processing');
    expect(waiting).toBeGreaterThanOrEqual(0);
    expect(waiting).toBeLessThan(balanceStarts);
  });

  it('still uploads transactions when the balance upload fails, and reports the failure', async () => {
    await sync({ balanceSuccess: false });

    expect(accountService.uploadWealthsimpleTransactions).toHaveBeenCalled();
    expect(mockProgressDialog.updateStepStatus).toHaveBeenCalledWith('acc-1', 'balance', 'error', 'Upload failed');
    expect(mockProgressDialog.showSummary).toHaveBeenCalledWith(expect.objectContaining({ success: 0, failed: 1 }));
    // lastSyncDate holds: the post-sync update runs only after a balance upload
    expect(accountService.updateAccountInList.mock.calls
      .some(([, fields]) => 'lastSyncDate' in fields)).toBe(false);
  });

  it('reports the balance change again with the transaction count', async () => {
    await sync({ uploadResult: { success: true, synced: 3, skipped: 0 } });

    const reports = mockProgressDialog.updateBalanceChange.mock.calls.map(([, data]) => data);
    expect(reports).toHaveLength(2);
    expect(reports[0]).not.toHaveProperty('transactionCount');
    expect(reports[1]).toMatchObject({ newBalance: 1100, transactionCount: 3 });
  });
});
