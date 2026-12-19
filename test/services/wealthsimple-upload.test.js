/**
 * Tests for Wealthsimple Upload Service
 */

import {
  uploadAllWealthsimpleAccountsToMonarch,
  buildSyncStepsForAccount,
  initSyncSteps,
  getLastUploadDate,
  clearLastUploadDate,
} from '../../src/services/wealthsimple-upload';
import toast from '../../src/ui/toast';
import * as accountService from '../../src/services/wealthsimple/account';
import wealthsimpleApi from '../../src/api/wealthsimple';
import { showProgressDialog } from '../../src/ui/components/progressDialog';
import * as positionsModule from '../../src/services/wealthsimple/positions';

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

describe('Wealthsimple Upload Service', () => {
  // Mock progress dialog object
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

  beforeEach(() => {
    vi.clearAllMocks();
    showProgressDialog.mockReturnValue(mockProgressDialog);
  });

  describe('uploadAllWealthsimpleAccountsToMonarch', () => {
    it('should successfully process accounts', async () => {
      wealthsimpleApi.fetchAccountBalances.mockResolvedValue({
        success: true,
        balances: new Map([
          ['acc-1', { amount: 10000, currency: 'CAD' }],
          ['acc-2', { amount: 20000, currency: 'CAD' }],
        ]),
      });

      const mockAccounts = [
        {
          wealthsimpleAccount: {
            id: 'acc-1',
            nickname: 'My TFSA',
            type: 'TFSA',
            currency: 'CAD',
            branch: 'WS',
          },
          monarchAccount: null,
          syncEnabled: true,
          lastSyncDate: null,
          uploadedTransactions: [],
        },
        {
          wealthsimpleAccount: {
            id: 'acc-2',
            nickname: 'My RRSP',
            type: 'RRSP',
            currency: 'CAD',
            branch: 'WS',
          },
          monarchAccount: null,
          syncEnabled: true,
          lastSyncDate: null,
          uploadedTransactions: [],
        },
      ];

      const mockMonarchAccount = { id: 'monarch-1', displayName: 'Test Account' };

      accountService.syncAccountListWithAPI.mockResolvedValue(mockAccounts);
      accountService.resolveWealthsimpleAccountMapping.mockResolvedValue(mockMonarchAccount);
      accountService.uploadWealthsimpleBalance.mockResolvedValue(false);
      accountService.uploadWealthsimpleTransactions.mockResolvedValue(false);

      await uploadAllWealthsimpleAccountsToMonarch();

      expect(accountService.syncAccountListWithAPI).toHaveBeenCalled();
      expect(accountService.resolveWealthsimpleAccountMapping).toHaveBeenCalledTimes(2);
      expect(mockProgressDialog.showSummary).toHaveBeenCalledWith({
        success: 0,
        failed: 2,
        skipped: 0,
      });
    });

    it('should handle no accounts found', async () => {
      accountService.syncAccountListWithAPI.mockResolvedValue([]);

      await uploadAllWealthsimpleAccountsToMonarch();

      expect(toast.show).toHaveBeenCalledWith(
        'No Wealthsimple accounts found',
        'debug',
      );
    });

    it('should handle null accounts response', async () => {
      accountService.syncAccountListWithAPI.mockResolvedValue(null);

      await uploadAllWealthsimpleAccountsToMonarch();

      expect(toast.show).toHaveBeenCalledWith(
        'No Wealthsimple accounts found',
        'debug',
      );
    });

    it('should handle API errors', async () => {
      const error = new Error('API connection failed');
      accountService.syncAccountListWithAPI.mockRejectedValue(error);

      await uploadAllWealthsimpleAccountsToMonarch();

      expect(toast.show).toHaveBeenCalledWith(
        'Error fetching accounts: API connection failed',
        'error',
      );
    });

    it('should handle single account', async () => {
      wealthsimpleApi.fetchAccountBalances.mockResolvedValue({
        success: true,
        balances: new Map([
          ['acc-1', { amount: 10000, currency: 'CAD' }],
        ]),
      });

      const mockAccounts = [
        {
          wealthsimpleAccount: {
            id: 'acc-1',
            nickname: 'My TFSA',
            type: 'TFSA',
          },
          monarchAccount: null,
          syncEnabled: true,
          lastSyncDate: null,
          uploadedTransactions: [],
        },
      ];

      const mockMonarchAccount = { id: 'monarch-1', displayName: 'Test Account' };

      accountService.syncAccountListWithAPI.mockResolvedValue(mockAccounts);
      accountService.resolveWealthsimpleAccountMapping.mockResolvedValue(mockMonarchAccount);
      accountService.uploadWealthsimpleBalance.mockResolvedValue(false);
      accountService.uploadWealthsimpleTransactions.mockResolvedValue(false);

      await uploadAllWealthsimpleAccountsToMonarch();

      expect(mockProgressDialog.showSummary).toHaveBeenCalledWith({
        success: 0,
        failed: 1,
        skipped: 0,
      });
    });

    it('should skip accounts with syncEnabled false', async () => {
      const mockAccounts = [
        {
          wealthsimpleAccount: {
            id: 'acc-1',
            nickname: 'My TFSA',
            type: 'TFSA',
          },
          syncEnabled: false,
        },
        {
          wealthsimpleAccount: {
            id: 'acc-2',
            nickname: 'My RRSP',
            type: 'RRSP',
          },
          syncEnabled: true,
        },
      ];

      wealthsimpleApi.fetchAccountBalances.mockResolvedValue({
        success: true,
        balances: new Map([
          ['acc-2', { amount: 20000, currency: 'CAD' }],
        ]),
      });

      const mockMonarchAccount = { id: 'monarch-1', displayName: 'Test Account' };

      accountService.syncAccountListWithAPI.mockResolvedValue(mockAccounts);
      accountService.resolveWealthsimpleAccountMapping.mockResolvedValue(mockMonarchAccount);
      accountService.uploadWealthsimpleBalance.mockResolvedValue(true);
      accountService.uploadWealthsimpleTransactions.mockResolvedValue(true);
      accountService.getAccountData.mockReturnValue(mockAccounts[1]);

      await uploadAllWealthsimpleAccountsToMonarch();

      // Should only process acc-2 (acc-1 has syncEnabled: false)
      expect(accountService.resolveWealthsimpleAccountMapping).toHaveBeenCalledTimes(1);
    });

    it('should handle all accounts being skipped', async () => {
      const mockAccounts = [
        {
          wealthsimpleAccount: { id: 'acc-1', nickname: 'TFSA' },
          syncEnabled: false,
        },
        {
          wealthsimpleAccount: { id: 'acc-2', nickname: 'RRSP' },
          syncEnabled: false,
        },
      ];

      accountService.syncAccountListWithAPI.mockResolvedValue(mockAccounts);

      await uploadAllWealthsimpleAccountsToMonarch();

      expect(toast.show).toHaveBeenCalledWith(
        'All accounts are marked as skipped',
        'debug',
      );
    });

    it('should handle balance fetch failure', async () => {
      const mockAccounts = [
        {
          wealthsimpleAccount: { id: 'acc-1', nickname: 'TFSA' },
          syncEnabled: true,
        },
      ];

      accountService.syncAccountListWithAPI.mockResolvedValue(mockAccounts);
      wealthsimpleApi.fetchAccountBalances.mockResolvedValue({
        success: false,
        error: 'Network error',
      });

      await uploadAllWealthsimpleAccountsToMonarch();

      expect(toast.show).toHaveBeenCalledWith(
        'Failed to fetch account balances. Please try again.',
        'error',
      );
    });

    it('should skip accounts with unavailable balance', async () => {
      const mockAccounts = [
        {
          wealthsimpleAccount: { id: 'acc-1', nickname: 'TFSA' },
          syncEnabled: true,
        },
      ];

      accountService.syncAccountListWithAPI.mockResolvedValue(mockAccounts);
      wealthsimpleApi.fetchAccountBalances.mockResolvedValue({
        success: true,
        balances: new Map(), // Empty - no balance for acc-1
      });

      await uploadAllWealthsimpleAccountsToMonarch();

      expect(accountService.resolveWealthsimpleAccountMapping).not.toHaveBeenCalled();
      // Check that initSteps was called and the balance step was set to error
      expect(mockProgressDialog.initSteps).toHaveBeenCalledWith('acc-1', expect.any(Array));
      expect(mockProgressDialog.updateStepStatus).toHaveBeenCalledWith('acc-1', 'balance', 'error', 'Balance unavailable');
      expect(mockProgressDialog.showSummary).toHaveBeenCalledWith({
        success: 0,
        failed: 1,
        skipped: 0,
      });
    });

    it('should handle successful upload of all accounts', async () => {
      const mockAccounts = [
        {
          wealthsimpleAccount: { id: 'acc-1', nickname: 'TFSA', type: 'MANAGED_TFSA' },
          syncEnabled: true,
        },
      ];

      accountService.syncAccountListWithAPI.mockResolvedValue(mockAccounts);
      wealthsimpleApi.fetchAccountBalances.mockResolvedValue({
        success: true,
        balances: new Map([
          ['acc-1', { amount: 10000, currency: 'CAD' }],
        ]),
      });
      wealthsimpleApi.fetchTransactions.mockResolvedValue([]);

      const mockMonarchAccount = { id: 'monarch-1', displayName: 'Test Account' };
      accountService.resolveWealthsimpleAccountMapping.mockResolvedValue(mockMonarchAccount);
      accountService.uploadWealthsimpleBalance.mockResolvedValue(true);
      accountService.uploadWealthsimpleTransactions.mockResolvedValue({ success: true, synced: 0, skipped: 0 });
      accountService.getAccountData.mockReturnValue(mockAccounts[0]);

      await uploadAllWealthsimpleAccountsToMonarch();

      expect(toast.show).toHaveBeenCalledWith(
        'Successfully uploaded all 1 Wealthsimple account(s)',
        'info',
      );
    });

    it('should stop processing when user cancels', async () => {
      const mockAccounts = [
        {
          wealthsimpleAccount: { id: 'acc-1', nickname: 'TFSA', type: 'MANAGED_TFSA' },
          syncEnabled: true,
        },
        {
          wealthsimpleAccount: { id: 'acc-2', nickname: 'RRSP', type: 'MANAGED_RRSP' },
          syncEnabled: true,
        },
      ];

      accountService.syncAccountListWithAPI.mockResolvedValue(mockAccounts);
      wealthsimpleApi.fetchAccountBalances.mockResolvedValue({
        success: true,
        balances: new Map([
          ['acc-1', { amount: 10000, currency: 'CAD' }],
          ['acc-2', { amount: 20000, currency: 'CAD' }],
        ]),
      });

      // First account returns cancelled
      accountService.resolveWealthsimpleAccountMapping.mockResolvedValue({ cancelled: true });

      await uploadAllWealthsimpleAccountsToMonarch();

      // Should only process first account (cancelled stops processing)
      expect(accountService.resolveWealthsimpleAccountMapping).toHaveBeenCalledTimes(1);
      expect(toast.show).toHaveBeenCalledWith('Upload process was cancelled', 'info');
    });

    it('should continue processing when user skips an account', async () => {
      const mockAccounts = [
        {
          wealthsimpleAccount: { id: 'acc-1', nickname: 'TFSA', type: 'MANAGED_TFSA' },
          syncEnabled: true,
        },
        {
          wealthsimpleAccount: { id: 'acc-2', nickname: 'RRSP', type: 'MANAGED_RRSP' },
          syncEnabled: true,
        },
      ];

      accountService.syncAccountListWithAPI.mockResolvedValue(mockAccounts);
      wealthsimpleApi.fetchAccountBalances.mockResolvedValue({
        success: true,
        balances: new Map([
          ['acc-1', { amount: 10000, currency: 'CAD' }],
          ['acc-2', { amount: 20000, currency: 'CAD' }],
        ]),
      });

      // First account skipped, second succeeds
      const mockMonarchAccount = { id: 'monarch-1', displayName: 'Test Account' };
      accountService.resolveWealthsimpleAccountMapping
        .mockResolvedValueOnce({ skipped: true })
        .mockResolvedValueOnce(mockMonarchAccount);
      accountService.uploadWealthsimpleBalance.mockResolvedValue(true);
      accountService.uploadWealthsimpleTransactions.mockResolvedValue(true);
      accountService.getAccountData.mockReturnValue(mockAccounts[1]);

      await uploadAllWealthsimpleAccountsToMonarch();

      // Should process both accounts
      expect(accountService.resolveWealthsimpleAccountMapping).toHaveBeenCalledTimes(2);
      expect(accountService.markAccountAsSkipped).toHaveBeenCalledWith('acc-1', true);
    });

    it('should handle mixed results summary', async () => {
      const mockAccounts = [
        {
          wealthsimpleAccount: { id: 'acc-1', nickname: 'TFSA', type: 'MANAGED_TFSA' },
          syncEnabled: true,
        },
        {
          wealthsimpleAccount: { id: 'acc-2', nickname: 'RRSP', type: 'MANAGED_RRSP' },
          syncEnabled: true,
        },
        {
          wealthsimpleAccount: { id: 'acc-3', nickname: 'Cash', type: 'CASH' },
          syncEnabled: true,
        },
      ];

      accountService.syncAccountListWithAPI.mockResolvedValue(mockAccounts);
      wealthsimpleApi.fetchAccountBalances.mockResolvedValue({
        success: true,
        balances: new Map([
          ['acc-1', { amount: 10000, currency: 'CAD' }],
          ['acc-2', { amount: 20000, currency: 'CAD' }],
          // acc-3 has no balance
        ]),
      });
      wealthsimpleApi.fetchTransactions.mockResolvedValue([]);

      const mockMonarchAccount = { id: 'monarch-1', displayName: 'Test Account' };
      accountService.resolveWealthsimpleAccountMapping.mockResolvedValue(mockMonarchAccount);
      accountService.uploadWealthsimpleBalance
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);
      accountService.uploadWealthsimpleTransactions
        .mockResolvedValueOnce({ success: true, synced: 1, skipped: 0 })
        .mockResolvedValueOnce({ success: false, error: 'Failed' });
      accountService.getAccountData.mockReturnValue(mockAccounts[0]);

      await uploadAllWealthsimpleAccountsToMonarch();

      // Final summary should show mixed results
      expect(toast.show).toHaveBeenCalledWith(
        expect.stringContaining('uploaded'),
        expect.any(String),
      );
    });
  });

  describe('getLastUploadDate', () => {
    it('should return lastSyncDate from account data', () => {
      accountService.getAccountData.mockReturnValue({
        wealthsimpleAccount: { id: 'acc-1' },
        lastSyncDate: '2025-12-15',
      });

      const result = getLastUploadDate('acc-1');

      expect(result).toBe('2025-12-15');
      expect(accountService.getAccountData).toHaveBeenCalledWith('acc-1');
    });

    it('should return null when account not found', () => {
      accountService.getAccountData.mockReturnValue(null);

      const result = getLastUploadDate('non-existent');

      expect(result).toBeNull();
    });

    it('should return null when lastSyncDate is not set', () => {
      accountService.getAccountData.mockReturnValue({
        wealthsimpleAccount: { id: 'acc-1' },
        lastSyncDate: null,
      });

      const result = getLastUploadDate('acc-1');

      expect(result).toBeNull();
    });

    it('should return null when lastSyncDate is undefined', () => {
      accountService.getAccountData.mockReturnValue({
        wealthsimpleAccount: { id: 'acc-1' },
      });

      const result = getLastUploadDate('acc-1');

      expect(result).toBeNull();
    });
  });

  describe('buildSyncStepsForAccount', () => {
    const { isInvestmentAccount } = positionsModule;

    it('includes all steps for SELF_DIRECTED_NON_REGISTERED_MARGIN', () => {
      isInvestmentAccount.mockReturnValue(true);

      const consolidatedAccount = {
        wealthsimpleAccount: { id: 'margin-1', type: 'SELF_DIRECTED_NON_REGISTERED_MARGIN' },
      };
      const steps = buildSyncStepsForAccount(consolidatedAccount);
      const stepKeys = steps.map((s) => s.key);

      expect(stepKeys).toContain('transactions');
      expect(stepKeys).toContain('pendingReconciliation');
      expect(stepKeys).toContain('balance');
      expect(stepKeys).toContain('positions');
      expect(stepKeys).toContain('cashSync');
      expect(stepKeys).not.toContain('creditLimit');
    });

    it('includes all steps for SELF_DIRECTED_NON_REGISTERED (parity check)', () => {
      isInvestmentAccount.mockReturnValue(true);

      const consolidatedAccount = {
        wealthsimpleAccount: { id: 'nonreg-1', type: 'SELF_DIRECTED_NON_REGISTERED' },
      };
      const steps = buildSyncStepsForAccount(consolidatedAccount);
      const stepKeys = steps.map((s) => s.key);

      expect(stepKeys).toContain('transactions');
      expect(stepKeys).toContain('pendingReconciliation');
      expect(stepKeys).toContain('balance');
      expect(stepKeys).toContain('positions');
      expect(stepKeys).toContain('cashSync');
    });

    it('includes a skipped-type marker and the balance step for unknown account type', () => {
      isInvestmentAccount.mockReturnValue(false);

      const consolidatedAccount = {
        wealthsimpleAccount: { id: 'unknown-1', type: 'UNKNOWN_TYPE' },
      };
      const steps = buildSyncStepsForAccount(consolidatedAccount);
      const stepKeys = steps.map((s) => s.key);

      expect(stepKeys).toEqual(['balance', 'unsupportedType']);
    });

    it('initSyncSteps marks an unsupported type\'s transaction step as skipped', () => {
      isInvestmentAccount.mockReturnValue(false);
      const dialog = { initSteps: vi.fn(), updateStepStatus: vi.fn() };

      initSyncSteps(dialog, { wealthsimpleAccount: { id: 'unknown-1', type: 'UNKNOWN_TYPE' } });

      expect(dialog.initSteps).toHaveBeenCalledWith('unknown-1', [
        { key: 'balance', name: 'Balance upload' },
        { key: 'unsupportedType', name: 'Transaction sync' },
      ]);
      expect(dialog.updateStepStatus).toHaveBeenCalledWith(
        'unknown-1', 'unsupportedType', 'skipped', 'Unsupported account type: UNKNOWN_TYPE',
      );
    });

    it('initSyncSteps leaves supported types\' steps pending', () => {
      isInvestmentAccount.mockReturnValue(false);
      const dialog = { initSteps: vi.fn(), updateStepStatus: vi.fn() };

      initSyncSteps(dialog, { wealthsimpleAccount: { id: 'cash-1', type: 'CASH' } });

      expect(dialog.initSteps).toHaveBeenCalledTimes(1);
      expect(dialog.updateStepStatus).not.toHaveBeenCalled();
    });

    it('builds cash-account steps for BUSINESS_CHEQUING', () => {
      isInvestmentAccount.mockReturnValue(false);

      const consolidatedAccount = {
        wealthsimpleAccount: { id: 'ca-cash-corporate-test01', type: 'BUSINESS_CHEQUING' },
      };
      const stepKeys = buildSyncStepsForAccount(consolidatedAccount).map((s) => s.key);

      expect(stepKeys).toEqual(['pendingReconciliation', 'balance', 'transactions']);
    });

    it('includes creditLimit step only for CREDIT_CARD', () => {
      isInvestmentAccount.mockReturnValue(false);

      const consolidatedAccount = {
        wealthsimpleAccount: { id: 'cc-1', type: 'CREDIT_CARD' },
      };
      const steps = buildSyncStepsForAccount(consolidatedAccount);
      const stepKeys = steps.map((s) => s.key);

      expect(stepKeys).toEqual(['creditLimit', 'pendingReconciliation', 'balance', 'transactions']);
      expect(stepKeys).not.toContain('positions');
      expect(stepKeys).not.toContain('cashSync');
    });

    it('orders pendingReconciliation BEFORE transactions', () => {
      // Regression: reconciliation must run first so settled transaction IDs are
      // recorded in the dedup store, preventing the settled version of a pending
      // transaction from being uploaded to Monarch as a new duplicate.
      isInvestmentAccount.mockReturnValue(false);

      const consolidatedAccount = {
        wealthsimpleAccount: { id: 'cc-1', type: 'CREDIT_CARD' },
      };
      const stepKeys = buildSyncStepsForAccount(consolidatedAccount).map((s) => s.key);

      expect(stepKeys.indexOf('pendingReconciliation')).toBeGreaterThanOrEqual(0);
      expect(stepKeys.indexOf('pendingReconciliation')).toBeLessThan(stepKeys.indexOf('transactions'));
    });

    it('orders pendingReconciliation before transactions for investment accounts too', () => {
      isInvestmentAccount.mockReturnValue(true);

      const consolidatedAccount = {
        wealthsimpleAccount: { id: 'tfsa-1', type: 'SELF_DIRECTED_TFSA' },
      };
      const stepKeys = buildSyncStepsForAccount(consolidatedAccount).map((s) => s.key);

      expect(stepKeys.indexOf('pendingReconciliation')).toBeLessThan(stepKeys.indexOf('transactions'));
    });

    it('has no pendingReconciliation step for PORTFOLIO_LINE_OF_CREDIT but keeps transactions', () => {
      isInvestmentAccount.mockReturnValue(false);

      const consolidatedAccount = {
        wealthsimpleAccount: { id: 'loc-1', type: 'PORTFOLIO_LINE_OF_CREDIT' },
      };
      const stepKeys = buildSyncStepsForAccount(consolidatedAccount).map((s) => s.key);

      expect(stepKeys).not.toContain('pendingReconciliation');
      expect(stepKeys).toContain('transactions');
    });

    it('builds savings-account steps for HISA_PORTFOLIO_NON_REGISTERED', () => {
      // HISA accounts hold no securities, so they must not get the holdings or
      // cash-sync steps that investment accounts receive.
      isInvestmentAccount.mockReturnValue(false);

      const consolidatedAccount = {
        wealthsimpleAccount: { id: 'non-registered-_O2LAk4_EQ', type: 'HISA_PORTFOLIO_NON_REGISTERED' },
      };
      const stepKeys = buildSyncStepsForAccount(consolidatedAccount).map((s) => s.key);

      expect(stepKeys).toEqual(['pendingReconciliation', 'balance', 'transactions']);
      expect(stepKeys).not.toContain('positions');
      expect(stepKeys).not.toContain('cashSync');
      expect(stepKeys).not.toContain('creditLimit');
    });

    it('builds savings-account steps for HISA_PORTFOLIO_NON_REGISTERED_USD', () => {
      isInvestmentAccount.mockReturnValue(false);

      const consolidatedAccount = {
        wealthsimpleAccount: { id: 'non-registered-usdhisa01', type: 'HISA_PORTFOLIO_NON_REGISTERED_USD' },
      };
      const stepKeys = buildSyncStepsForAccount(consolidatedAccount).map((s) => s.key);

      expect(stepKeys).toEqual(['pendingReconciliation', 'balance', 'transactions']);
    });

    it('builds cash-account steps for YOUTH_CASH', () => {
      // Youth Cash accounts behave exactly like regular CASH accounts: no
      // holdings, no credit limit, and balance comes straight from the API.
      isInvestmentAccount.mockReturnValue(false);

      const consolidatedAccount = {
        wealthsimpleAccount: { id: 'ca-cash-msb-qiVT16TVQQ', type: 'YOUTH_CASH' },
      };
      const stepKeys = buildSyncStepsForAccount(consolidatedAccount).map((s) => s.key);

      expect(stepKeys).toEqual(['pendingReconciliation', 'balance', 'transactions']);
      expect(stepKeys).not.toContain('positions');
      expect(stepKeys).not.toContain('cashSync');
      expect(stepKeys).not.toContain('creditLimit');
    });

    it.each(['MANAGED_JOINT_RESP_FAMILY', 'SELF_DIRECTED_JOINT_RESP_FAMILY'])(
      'builds full investment steps for %s',
      (accountType) => {
        isInvestmentAccount.mockReturnValue(true);

        const consolidatedAccount = {
          wealthsimpleAccount: { id: 'resp-joint-1', type: accountType },
        };
        const stepKeys = buildSyncStepsForAccount(consolidatedAccount).map((s) => s.key);

        expect(stepKeys).toEqual(['pendingReconciliation', 'balance', 'transactions', 'positions', 'cashSync']);
      },
    );

    it.each([
      'MANAGED_PORTFOLIO_RESP',
      'MANAGED_PORTFOLIO_RESP_FAMILY',
      'MANAGED_PORTFOLIO_JOINT_RESP',
      'MANAGED_PORTFOLIO_JOINT_RESP_FAMILY',
    ])(
      'builds full investment steps for %s',
      (accountType) => {
        isInvestmentAccount.mockReturnValue(true);

        const consolidatedAccount = {
          wealthsimpleAccount: { id: 'resp-managed-portfolio-1', type: accountType },
        };
        const stepKeys = buildSyncStepsForAccount(consolidatedAccount).map((s) => s.key);

        expect(stepKeys).toEqual(['pendingReconciliation', 'balance', 'transactions', 'positions', 'cashSync']);
      },
    );
  });

  describe('clearLastUploadDate', () => {
    it('should call updateAccountInList with null lastSyncDate', () => {
      clearLastUploadDate('acc-1');

      expect(accountService.updateAccountInList).toHaveBeenCalledWith('acc-1', { lastSyncDate: null });
    });

    it('should handle different account IDs', () => {
      clearLastUploadDate('different-id');

      expect(accountService.updateAccountInList).toHaveBeenCalledWith('different-id', { lastSyncDate: null });
    });
  });
});
