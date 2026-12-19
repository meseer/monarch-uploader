/**
 * Tests for the Wealthsimple balance change summary: the baseline is the balance
 * the previous sync uploaded, read before this sync saves its own.
 */

import { uploadAllWealthsimpleAccountsToMonarch } from '../../src/services/wealthsimple-upload';
import * as accountService from '../../src/services/wealthsimple/account';
import wealthsimpleApi from '../../src/api/wealthsimple';
import { showProgressDialog } from '../../src/ui/components/progressDialog';
import { accountNeedsBalanceReconstruction } from '../../src/services/wealthsimple/balance';
import { isInvestmentAccount } from '../../src/services/wealthsimple/positions';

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

async function sync(account, { balance = 1100, synced = 0 } = {}) {
  const stored = { syncEnabled: true, ...account };
  accountService.syncAccountListWithAPI.mockResolvedValue([stored]);
  wealthsimpleApi.fetchAccountBalances.mockResolvedValue({
    success: true,
    balances: new Map([[stored.wealthsimpleAccount.id, { amount: balance, currency: 'CAD' }]]),
  });
  wealthsimpleApi.fetchTransactions.mockResolvedValue([]);
  accountService.resolveWealthsimpleAccountMapping.mockResolvedValue({ id: 'monarch-1', displayName: 'Mapped' });
  accountService.uploadWealthsimpleBalance.mockResolvedValue(true);
  accountService.uploadWealthsimpleTransactions.mockResolvedValue({ success: true, synced, skipped: 0 });
  accountService.getAccountData.mockReturnValue(stored);

  await uploadAllWealthsimpleAccountsToMonarch();

  // The last report is the one the dialog shows: it carries the transaction count
  const calls = mockProgressDialog.updateBalanceChange.mock.calls;
  return calls.length > 0 ? calls[calls.length - 1][1] : undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
  showProgressDialog.mockReturnValue(mockProgressDialog);
  isInvestmentAccount.mockReturnValue(false);
  accountNeedsBalanceReconstruction.mockReturnValue(false);
});

describe('Wealthsimple balance change summary', () => {
  it('compares against the stored lastSyncBalance', async () => {
    isInvestmentAccount.mockReturnValue(true);

    const data = await sync({
      wealthsimpleAccount: { id: 'acc-1', nickname: 'TFSA', type: 'MANAGED_TFSA' },
      lastSyncDate: '2025-12-20',
      lastSyncBalance: 1000,
      lastSyncBalanceDate: '2025-12-20',
      balanceCheckpoint: { date: '2025-11-01', amount: 1 },
    });

    expect(data).toEqual({
      oldBalance: 1000,
      newBalance: 1100,
      lastUploadDate: '2025-12-20',
      changePercent: expect.any(Number),
      accountType: 'investment',
      transactionCount: 0,
    });
    expect(data.changePercent).toBeCloseTo(10, 5);
  });

  it('falls back to the checkpoint for accounts without balance reconstruction', async () => {
    isInvestmentAccount.mockReturnValue(true);

    const data = await sync({
      wealthsimpleAccount: { id: 'acc-1', nickname: 'TFSA', type: 'MANAGED_TFSA' },
      lastSyncDate: '2025-12-20',
      balanceCheckpoint: { date: '2025-12-20', amount: 1000 },
    });

    expect(data).toMatchObject({ oldBalance: 1000, lastUploadDate: '2025-12-20', newBalance: 1100 });
  });

  it('does not use a reconstruction checkpoint as the baseline', async () => {
    // For these accounts the checkpoint is the balance at the start of the
    // lookback window, not the balance a previous sync uploaded.
    accountNeedsBalanceReconstruction.mockReturnValue(true);

    const data = await sync({
      wealthsimpleAccount: { id: 'acc-2', nickname: 'Cash', type: 'CASH' },
      lastSyncDate: '2025-12-20',
      balanceCheckpoint: { date: '2025-10-05', amount: 400 },
    }, { synced: 4 });

    expect(data).toEqual({ newBalance: 1100, accountType: 'cash', transactionCount: 4 });
  });

  it('shows only the current balance without any baseline', async () => {
    const data = await sync({
      wealthsimpleAccount: { id: 'acc-3', nickname: 'Cash', type: 'CASH' },
      lastSyncDate: '2025-12-20',
    });

    expect(data).toEqual({ newBalance: 1100, accountType: 'cash', transactionCount: 0 });
  });

  it('stores this sync\'s balance as the next baseline', async () => {
    await sync({ wealthsimpleAccount: { id: 'acc-4', nickname: 'Cash', type: 'CASH' } });

    expect(accountService.updateAccountInList).toHaveBeenCalledWith('acc-4', expect.objectContaining({
      lastSyncBalance: 1100,
      lastSyncBalanceDate: '2026-01-03',
    }));
  });
});
