/**
 * Tests for a Wealthsimple credit card sync: the credit limit step runs first,
 * then the balance, and the summary treats the card as credit.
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
vi.mock('../../src/services/common/pendingReconciliation', () => ({
  fetchMonarchPendingTransactions: vi.fn(() => Promise.resolve({ noPendingTag: true })),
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

const CARD = {
  wealthsimpleAccount: { id: 'cc-1', nickname: 'Card', type: 'CREDIT_CARD' },
  syncEnabled: true,
  lastSyncDate: '2025-12-20',
};

async function syncCard({ accountData = CARD, refreshed = CARD, creditLimitSuccess = true, balance = 250 } = {}) {
  accountService.syncAccountListWithAPI.mockResolvedValue([CARD]);
  wealthsimpleApi.fetchAccountBalances.mockResolvedValue({
    success: true,
    balances: new Map([['cc-1', balance === null ? { currency: 'CAD' } : { amount: balance, currency: 'CAD' }]]),
  });
  wealthsimpleApi.fetchTransactions.mockResolvedValue([]);
  accountService.resolveWealthsimpleAccountMapping.mockResolvedValue({ id: 'monarch-1', displayName: 'Mapped' });
  accountService.uploadWealthsimpleBalance.mockResolvedValue(true);
  accountService.uploadWealthsimpleTransactions.mockResolvedValue({ success: true, synced: 0, skipped: 0 });
  accountService.syncCreditLimit.mockResolvedValue(creditLimitSuccess);
  // The credit limit step reads the account, then reads it again once the
  // limit is synced; every other read sees the plain card.
  let creditLimitStarted = false;
  mockProgressDialog.updateStepStatus.mockImplementation((_id, key, status) => {
    if (key === 'creditLimit' && status === 'processing') creditLimitStarted = true;
  });
  accountService.getAccountData.mockImplementation(() => {
    if (!creditLimitStarted) return CARD;
    if (accountService.syncCreditLimit.mock.calls.length > 0) return refreshed;
    return accountData;
  });

  await uploadAllWealthsimpleAccountsToMonarch();
  return mockProgressDialog.updateStepStatus.mock.calls.filter(([, key]) => key === 'creditLimit');
}

beforeEach(() => {
  vi.clearAllMocks();
  showProgressDialog.mockReturnValue(mockProgressDialog);
  accountNeedsBalanceReconstruction.mockReturnValue(false);
});

describe('Wealthsimple credit card sync', () => {
  it('syncs the credit limit before the balance', async () => {
    const calls = await syncCard({ refreshed: { ...CARD, lastSyncedCreditLimit: 5000 } });

    expect(calls.at(-1)).toEqual(['cc-1', 'creditLimit', 'success', '$5,000']);
    expect(accountService.syncCreditLimit.mock.invocationCallOrder[0])
      .toBeLessThan(accountService.uploadWealthsimpleBalance.mock.invocationCallOrder[0]);
  });

  it('says Synced when no limit is stored after the sync', async () => {
    const calls = await syncCard();

    expect(calls.at(-1)).toEqual(['cc-1', 'creditLimit', 'success', 'Synced']);
  });

  it('marks the step failed when the credit limit sync fails', async () => {
    const calls = await syncCard({ creditLimitSuccess: false });

    expect(calls.at(-1)).toEqual(['cc-1', 'creditLimit', 'error', 'Sync failed']);
  });

  it('skips the step when the account data is missing', async () => {
    const calls = await syncCard({ accountData: null });

    expect(calls.at(-1)).toEqual(['cc-1', 'creditLimit', 'skipped', 'Account data unavailable']);
    expect(accountService.syncCreditLimit).not.toHaveBeenCalled();
  });

  it('summarizes the card as credit', async () => {
    await syncCard();

    expect(mockProgressDialog.updateBalanceChange.mock.calls[0][1]).toMatchObject({ newBalance: 250, accountType: 'credit' });
  });

  it('reports no change when the card has no balance amount', async () => {
    await syncCard({ balance: null });

    expect(mockProgressDialog.updateBalanceChange).not.toHaveBeenCalled();
  });
});
