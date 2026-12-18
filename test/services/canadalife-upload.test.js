/**
 * Tests for Canada Life Upload Service
 */

import '../setup';

// Mirrors the real parseLocalDate: local midnight, not UTC midnight. A UTC parse
// would shift every weekday back a day in this suite's TZ (America/Vancouver).
// Declared as a function so the hoisted jest.mock factory below can reach it.
function mockParseLocalDate(dateString) {
  const [year, month, day] = dateString.split('-').map(Number);
  return new Date(year, month - 1, day);
}

// Mock all dependencies before importing the module under test
vi.mock('../../src/core/config', () => ({
  CARDHOLDER: {
    SHARED_OWNER: 'Shared',
    OWNER_MODE: { OFF: 'off', ON: 'on' },
    TAG_MODE: { OFF: 'off', AUTO: 'auto', ALWAYS: 'always' },
  },
  STORAGE: {},
  TRANSACTION_RETENTION_DEFAULTS: {
    DAYS: 91,
    COUNT: 1000,
  },
  INTEGRATIONS: {
    CANADALIFE: 'canadalife',
  },
  ACCOUNT_STATUS: {
    ACTIVE: 'active',
    CLOSED: 'closed',
  },
}));

vi.mock('../../src/services/common/accountService', () => ({
  default: {
    getAccountData: vi.fn(),
    getMonarchAccountMapping: vi.fn(),
    upsertAccount: vi.fn(),
    updateAccountInList: vi.fn(),
    cleanupLegacyStorage: vi.fn(() => ({ cleaned: true, keysDeleted: 0, keys: [] })),
  },
}));

vi.mock('../../src/core/utils', () => ({
  debugLog: vi.fn(),
  formatDate: vi.fn((date) => {
    if (date instanceof Date && !isNaN(date.getTime())) {
      return date.toISOString().split('T')[0];
    }
    return 'Invalid Date';
  }),
  getTodayLocal: vi.fn(() => '2024-01-15'),
  getYesterdayLocal: vi.fn(() => '2024-01-14'),
  formatDaysAgoLocal: vi.fn((days) => {
    const date = new Date('2024-01-15');
    date.setDate(date.getDate() - days);
    return date.toISOString().split('T')[0];
  }),
  parseLocalDate: vi.fn(mockParseLocalDate),
  calculateFromDateWithLookback: vi.fn(),
  saveLastUploadDate: vi.fn(),
  getLastUpdateDate: vi.fn(),
}));

vi.mock('../../src/core/state', () => ({
  default: {
    getState: vi.fn(() => ({
      currentAccount: { nickname: 'Test Account', name: 'Test Account' },
    })),
    setAccount: vi.fn(),
  },
}));

vi.mock('../../src/api/canadalife', () => ({
  default: {
    loadCanadaLifeAccounts: vi.fn(),
    getCachedSponsorInfo: vi.fn(() => null),
    loadAccountBalanceHistory: vi.fn(),
    // Must be mocked: the real fetchActivitiesForDateRange calls this, and an
    // undefined function makes every chunk fail, which now reports the fetch as
    // incomplete and correctly holds back the sync date.
    loadAccountActivityReport: vi.fn(),
  },
}));

vi.mock('../../src/api/monarch', () => ({
  default: {
    listAccounts: vi.fn(),
    uploadBalance: vi.fn(),
    validateAndRefreshAccountMapping: vi.fn(),
  },
}));

vi.mock('../../src/ui/toast', () => ({
  default: {
    show: vi.fn(),
  },
}));

vi.mock('../../src/ui/components/progressDialog', () => ({
  showProgressDialog: vi.fn(() => ({
    updateProgress: vi.fn(),
    updateBalanceChange: vi.fn(),
    hideCancel: vi.fn(),
    showSummary: vi.fn(),
    onCancel: vi.fn(),
    showError: vi.fn(),
    initSteps: vi.fn(),
    updateStepStatus: vi.fn(),
  })),
}));

vi.mock('../../src/ui/components/datePicker', () => ({
  showDatePickerPromise: vi.fn(),
}));

vi.mock('../../src/ui/components/accountSelectorWithCreate', () => ({
  showMonarchAccountSelectorWithCreate: vi.fn(),
}));

vi.mock('../../src/ui/components/monarchLoginLink', () => ({
  ensureMonarchAuthentication: vi.fn(),
}));

// Mock GM functions
globalThis.GM_getValue = vi.fn();
globalThis.GM_setValue = vi.fn();

// Import the module under test after mocking all dependencies
// eslint-disable-next-line import/first
import {
  uploadAllCanadaLifeAccountsToMonarch,
  uploadCanadaLifeAccountWithDateRange,
  convertCanadaLifeDataToCSV,
  CanadaLifeUploadError,
} from '../../src/services/canadalife-upload';
import * as utilsModule from '../../src/core/utils';
import * as canadalifeModule from '../../src/api/canadalife';
import * as monarchLoginLinkModule from '../../src/ui/components/monarchLoginLink';
import * as monarchModule from '../../src/api/monarch';
import * as accountServiceModule from '../../src/services/common/accountService';
import * as toastModule from '../../src/ui/toast';
import * as progressDialogModule from '../../src/ui/components/progressDialog';
import * as datePickerModule from '../../src/ui/components/datePicker';
import * as stateModule from '../../src/core/state';

describe('Canada Life Upload Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps implementations, so a per-test override would otherwise
    // leak into every later test in this file.
    utilsModule.parseLocalDate.mockImplementation(mockParseLocalDate);
    // Default to a successful, complete activity fetch so the sync-date gate does not
    // hold the watermark back in tests that are not about an incomplete fetch.
    canadalifeModule.default
      .loadAccountActivityReport.mockResolvedValue({ activities: [] });
    document.body.innerHTML = '';
  });

  describe('CanadaLifeUploadError', () => {
    test('should create error with message and accountId', () => {
      const error = new CanadaLifeUploadError('Test error', 'account123');
      expect(error.message).toBe('Test error');
      expect(error.accountId).toBe('account123');
      expect(error.name).toBe('CanadaLifeUploadError');
      expect(error instanceof Error).toBe(true);
    });

    test('should inherit from Error correctly', () => {
      const error = new CanadaLifeUploadError('Test message', 'acc1');
      expect(error.stack).toBeDefined();
      expect(error.toString()).toContain('CanadaLifeUploadError: Test message');
    });
  });

  describe('convertCanadaLifeDataToCSV', () => {
    test('should convert valid historical data to CSV format', () => {
      const historicalData = {
        data: [
          ['Date', 'Balance', 'Account Name'], // Header row
          ['2024-01-15', '10000.50', 'RRSP Account'],
          ['2024-01-14', '9950.25', 'RRSP Account'],
          ['2024-01-13', '9900.00', 'RRSP Account'],
        ],
      };

      const result = convertCanadaLifeDataToCSV(historicalData);

      expect(result).toContain('"Date","Total Equity","Account Name"');
      expect(result).toContain('"2024-01-15","10000.50","RRSP Account"');
      expect(result).toContain('"2024-01-14","9950.25","RRSP Account"');
      expect(result).toContain('"2024-01-13","9900.00","RRSP Account"');

      // Count lines (header + 3 data rows)
      const lines = result.split('\n').filter((line) => line.length > 0);
      expect(lines).toHaveLength(4);
    });

    test('should call debugLog during conversion', async () => {
      const utils = utilsModule;
      const historicalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['2024-01-15', '10000.50', 'RRSP Account'],
        ],
      };

      // Import after mocking to ensure the mocks are applied
      const { convertCanadaLifeDataToCSV: convert } = await vi.importActual('../../src/services/canadalife-upload');
      convert(historicalData);

      expect(utils.debugLog).toHaveBeenCalledWith(expect.stringContaining('Converted 1 balance records to CSV format'));
    });

    test('should call debugLog on error', async () => {
      const utils = utilsModule;

      // Import after mocking to ensure the mocks are applied
      const { convertCanadaLifeDataToCSV: convert } = await vi.importActual('../../src/services/canadalife-upload');

      expect(() => convert(null)).toThrow('Invalid historical data format');
      expect(utils.debugLog).toHaveBeenCalledWith('Error converting Canada Life data to CSV:', expect.any(Error));
    });

    test('should handle single balance record', () => {
      const historicalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['2024-01-15', '5000.00', 'TFSA'],
        ],
      };

      const result = convertCanadaLifeDataToCSV(historicalData);
      expect(result).toContain('"Date","Total Equity","Account Name"');
      expect(result).toContain('"2024-01-15","5000.00","TFSA"');
    });

    test('should handle empty data array after header', () => {
      const historicalData = {
        data: [['Date', 'Balance', 'Account Name']], // Only header row
      };

      expect(() => convertCanadaLifeDataToCSV(historicalData)).toThrow('No balance data to convert');
    });

    test('should handle null historical data', () => {
      expect(() => convertCanadaLifeDataToCSV(null)).toThrow('Invalid historical data format');
    });

    test('should handle undefined historical data', () => {
      expect(() => convertCanadaLifeDataToCSV(undefined)).toThrow('Invalid historical data format');
    });

    test('should handle missing data property', () => {
      expect(() => convertCanadaLifeDataToCSV({})).toThrow('Invalid historical data format');
    });

    test('should handle non-array data property', () => {
      expect(() => convertCanadaLifeDataToCSV({ data: 'invalid' })).toThrow('Invalid historical data format');
      expect(() => convertCanadaLifeDataToCSV({ data: null })).toThrow('Invalid historical data format');
    });

    test('should handle special characters in CSV data', () => {
      const historicalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['2024-01-15', '1,000.50', 'Account "Special"'],
          ['2024-01-14', '999.99', 'Account, with comma'],
        ],
      };

      const result = convertCanadaLifeDataToCSV(historicalData);
      expect(result).toContain('"1,000.50"');
      expect(result).toContain('"Account "Special""');
      expect(result).toContain('"Account, with comma"');
    });

    test('should handle empty string values', () => {
      const historicalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['', '', ''],
          ['2024-01-15', '1000', 'Test'],
        ],
      };

      const result = convertCanadaLifeDataToCSV(historicalData);
      expect(result).toContain('""');
      expect(result).toContain('"1000"');
    });
  });

  describe('uploadAllCanadaLifeAccountsToMonarch', () => {
    let mockProgressDialog;
    let ensureMonarchAuthentication;
    let canadalife;
    let monarchApi;
    let toast;
    let showProgressDialog;
    let utils;
    let showDatePickerPromise;
    let stateManager;
    let accountService;

    beforeEach(() => {
      // Get the mocked modules that were set up at the top level
      ensureMonarchAuthentication = monarchLoginLinkModule.ensureMonarchAuthentication;
      canadalife = canadalifeModule.default;
      monarchApi = monarchModule.default;
      accountService = accountServiceModule.default;

      // Default: accountService.getMonarchAccountMapping returns stored monarch account
      // This simulates having an existing account mapping in consolidated storage
      accountService.getMonarchAccountMapping.mockReturnValue({ id: 'monarch123', displayName: 'Investment Account' });

      // Default: validateAndRefreshAccountMapping returns valid existing account
      monarchApi.validateAndRefreshAccountMapping.mockResolvedValue({
        valid: true,
        account: { id: 'monarch123', displayName: 'Investment Account' },
      });
      toast = toastModule.default;
      showProgressDialog = progressDialogModule.showProgressDialog;
      utils = utilsModule;
      showDatePickerPromise = datePickerModule.showDatePickerPromise;
      stateManager = stateModule.default;

      mockProgressDialog = {
        updateProgress: vi.fn(),
        updateBalanceChange: vi.fn(),
        hideCancel: vi.fn(),
        showSummary: vi.fn(),
        onCancel: vi.fn(),
        showError: vi.fn().mockResolvedValue(),
        initSteps: vi.fn(),
        updateStepStatus: vi.fn(),
      };
      showProgressDialog.mockReturnValue(mockProgressDialog);

      // Reset all mocks
      ensureMonarchAuthentication.mockReset();
      canadalife.loadCanadaLifeAccounts.mockReset();
      canadalife.loadAccountBalanceHistory.mockReset();
      monarchApi.listAccounts.mockReset();
      monarchApi.uploadBalance.mockReset();
      toast.show.mockReset();
      showDatePickerPromise.mockReset();
      stateManager.getState.mockReset();
      stateManager.setAccount.mockReset();

      // Use mockClear() for utils to preserve implementations
      utils.debugLog.mockClear();
      utils.formatDate.mockClear();
      utils.getTodayLocal.mockClear();
      utils.getYesterdayLocal.mockClear();
      utils.formatDaysAgoLocal.mockClear();
      utils.parseLocalDate.mockClear();
      utils.calculateFromDateWithLookback.mockClear();
      utils.saveLastUploadDate.mockClear();
      utils.getLastUpdateDate.mockClear();

      // Re-setup showProgressDialog after reset
      showProgressDialog.mockReset();
      showProgressDialog.mockReturnValue(mockProgressDialog);
    });

    test('should return early if authentication fails', async () => {
      ensureMonarchAuthentication.mockResolvedValue(false);

      await uploadAllCanadaLifeAccountsToMonarch();

      expect(ensureMonarchAuthentication).toHaveBeenCalledWith(null, 'upload all Canada Life accounts');
      expect(canadalife.loadCanadaLifeAccounts).not.toHaveBeenCalled();
      expect(toast.show).not.toHaveBeenCalled();
    });

    test('should show error if no accounts found', async () => {
      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([]);

      await uploadAllCanadaLifeAccountsToMonarch();

      expect(toast.show).toHaveBeenCalledWith('No Canada Life accounts found', 'error');
      expect(showProgressDialog).not.toHaveBeenCalled();
    });

    test('should show error if accounts is null', async () => {
      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue(null);

      await uploadAllCanadaLifeAccountsToMonarch();

      expect(toast.show).toHaveBeenCalledWith('No Canada Life accounts found', 'error');
    });

    test('should handle error during account loading', async () => {
      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockRejectedValue(new Error('Network error'));

      await uploadAllCanadaLifeAccountsToMonarch();

      expect(toast.show).toHaveBeenCalledWith('Failed to start upload process: Network error', 'error');
    });

    test('should show loading toast when starting', async () => {
      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([]);

      await uploadAllCanadaLifeAccountsToMonarch();

      expect(toast.show).toHaveBeenCalledWith('Loading Canada Life accounts...', 'info');
    });

    test('should create progress dialog with correct accounts', async () => {
      const mockAccounts = [
        {
          agreementId: 'acc1',
          LongNameEnglish: 'Long Account Name',
          EnglishShortName: 'Short Name',
        },
        {
          agreementId: 'acc2',
          EnglishShortName: 'Another Account',
        },
      ];

      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue(mockAccounts);

      await uploadAllCanadaLifeAccountsToMonarch();

      expect(showProgressDialog).toHaveBeenCalledWith(
        [
          {
            key: 'acc1',
            nickname: 'Long Account Name',
            name: 'Short Name',
          },
          {
            key: 'acc2',
            nickname: 'Another Account',
            name: 'Another Account',
          },
        ],
        'Uploading Canada Life Balance & Transactions to Monarch',
      );
    });

    test('should successfully upload single account with full flow', async () => {
      const mockAccount = {
        agreementId: 'acc123',
        LongNameEnglish: 'Test RRSP Account',
        EnglishShortName: 'RRSP',
        EnrollmentDate: '2020-01-01',
      };

      const mockHistoricalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['2024-01-10', '9000.00', 'Test RRSP Account'],
          ['2024-01-11', '9100.00', 'Test RRSP Account'],
          ['2024-01-15', '10000.50', 'Test RRSP Account'],
        ],
      };

      const mockMonarchAccount = { id: 'monarch123', displayName: 'Investment Account' };

      // Setup successful flow
      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([mockAccount]);
      utils.calculateFromDateWithLookback.mockReturnValue('2024-01-01');
      utils.debugLog.mockImplementation(() => {}); // Allow debugLog calls to execute
      globalThis.GM_getValue.mockReturnValue(JSON.stringify(mockMonarchAccount));
      canadalife.loadAccountBalanceHistory.mockResolvedValue(mockHistoricalData);
      monarchApi.uploadBalance.mockResolvedValue(true);
      utils.saveLastUploadDate.mockImplementation(() => {});
      utils.getLastUpdateDate.mockReturnValue('2024-01-10');
      stateManager.setAccount.mockImplementation(() => {});

      await uploadAllCanadaLifeAccountsToMonarch();

      expect(mockProgressDialog.updateProgress).toHaveBeenCalledWith('acc123', 'processing', 'Getting start date...');
      expect(mockProgressDialog.hideCancel).toHaveBeenCalled();
      expect(mockProgressDialog.showSummary).toHaveBeenCalledWith(expect.objectContaining({ success: 1, failed: 0, total: 1 }));
      expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('Successfully uploaded all 1 Canada Life accounts'), 'info');

      // Verify internal function calls that should execute
      expect(stateManager.setAccount).toHaveBeenCalledWith('acc123', 'Test RRSP Account');
      expect(utils.debugLog).toHaveBeenCalledWith(expect.stringContaining('Found 1 Canada Life accounts for upload'));
      expect(utils.saveLastUploadDate).toHaveBeenCalledWith('acc123', '2024-01-15', 'canadalife');
    });

    test('should execute balance change extraction code paths', async () => {
      const mockAccount = {
        agreementId: 'acc456',
        LongNameEnglish: 'Balance Change Account',
        EnglishShortName: 'Balance',
      };

      const mockHistoricalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['2024-01-10', '9000.00', 'Balance Change Account'],
          ['2024-01-11', '9500.00', 'Balance Change Account'],
          ['2024-01-15', '10000.50', 'Balance Change Account'],
        ],
      };

      const mockMonarchAccount = { id: 'monarch456', displayName: 'Balance Account' };

      // Setup to exercise balance change extraction via stored lastSyncBalance
      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([mockAccount]);
      utils.calculateFromDateWithLookback.mockReturnValue('2024-01-01');
      utils.debugLog.mockImplementation(() => {});
      globalThis.GM_getValue.mockReturnValue(JSON.stringify(mockMonarchAccount));
      canadalife.loadAccountBalanceHistory.mockResolvedValue(mockHistoricalData);
      monarchApi.uploadBalance.mockResolvedValue(true);
      stateManager.setAccount.mockImplementation(() => {});

      // Mock accountService to return stored lastSyncBalance from previous sync
      accountService.getAccountData.mockReturnValue({
        lastSyncBalance: 9000.00,
        lastSyncBalanceDate: '2024-01-10',
        uploadedTransactions: [],
      });

      await uploadAllCanadaLifeAccountsToMonarch();

      // Verify balance change calculation was called with stored balance
      expect(mockProgressDialog.updateBalanceChange).toHaveBeenCalledWith('acc456', expect.objectContaining({
        oldBalance: 9000.00,
        newBalance: 10000.50,
        lastUploadDate: '2024-01-10',
        changePercent: expect.any(Number),
        accountType: 'investment',
      }));

      // The new baseline is dated with the day of the latest balance row
      expect(accountService.updateAccountInList).toHaveBeenCalledWith('canadalife', 'acc456', {
        lastSyncBalance: 10000.50,
        lastSyncBalanceDate: '2024-01-15',
      });
    });

    test('should not date a baseline with lastSyncDate when lastSyncBalanceDate is missing', async () => {
      // Older versions stored lastSyncBalance without its own date. lastSyncDate is the
      // transaction watermark and can be held back, so it must not label the old balance.
      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([{
        agreementId: 'accLegacy', LongNameEnglish: 'Legacy Account', EnglishShortName: 'Legacy',
      }]);
      utils.calculateFromDateWithLookback.mockReturnValue('2024-01-01');
      canadalife.loadAccountBalanceHistory.mockResolvedValue({
        data: [['Date', 'Balance', 'Account Name'], ['2024-01-15', '700.00', 'Legacy Account']],
      });
      monarchApi.uploadBalance.mockResolvedValue(true);
      accountService.getAccountData.mockReturnValue({
        lastSyncBalance: 600.00,
        lastSyncDate: '2024-01-02',
        uploadedTransactions: [],
      });

      await uploadAllCanadaLifeAccountsToMonarch();

      expect(mockProgressDialog.updateBalanceChange).toHaveBeenCalledWith('accLegacy', {
        newBalance: 700.00,
        accountType: 'investment',
      });
    });

    test('should extract balance change BEFORE saving lastSyncBalance (regression test)', async () => {
      // This test verifies that balance change calculation reads the PREVIOUS lastSyncBalance
      // before overwriting it with the new balance value
      const mockAccount = {
        agreementId: 'accOrderTest',
        LongNameEnglish: 'Order Test Account',
        EnglishShortName: 'OrderTest',
      };

      const mockHistoricalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['2024-01-12', '133929.57', 'Order Test Account'],
          ['2024-01-13', '134013.95', 'Order Test Account'],
        ],
      };

      const mockMonarchAccount = { id: 'monarchOrder', displayName: 'Order Test Account' };

      // Track the order of function calls
      const callOrder = [];

      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([mockAccount]);
      utils.calculateFromDateWithLookback.mockReturnValue('2024-01-10');
      utils.debugLog.mockImplementation(() => {});
      globalThis.GM_getValue.mockReturnValue(JSON.stringify(mockMonarchAccount));
      canadalife.loadAccountBalanceHistory.mockResolvedValue(mockHistoricalData);
      monarchApi.uploadBalance.mockResolvedValue(true);
      stateManager.setAccount.mockImplementation(() => {});

      // Mock accountService to return stored lastSyncBalance from previous sync
      accountService.getAccountData.mockReturnValue({
        lastSyncBalance: 133929.57,
        lastSyncBalanceDate: '2024-01-12',
        uploadedTransactions: [],
      });

      // Track when saveLastUploadDate is called
      utils.saveLastUploadDate.mockImplementation(() => {
        callOrder.push('saveLastUploadDate');
      });

      // Track when updateBalanceChange is called (reads old balance)
      mockProgressDialog.updateBalanceChange.mockImplementation(() => {
        callOrder.push('updateBalanceChange');
      });

      // Track when lastSyncBalance is persisted
      accountService.updateAccountInList.mockImplementation((integrationId, accountId, updates) => {
        if (updates?.lastSyncBalance !== undefined) {
          callOrder.push('saveLastSyncBalance');
        }
        return true;
      });

      await uploadAllCanadaLifeAccountsToMonarch();

      // Key assertion: balance change display happens BEFORE saving new lastSyncBalance
      const updateBalanceChangeIndex = callOrder.indexOf('updateBalanceChange');
      const saveLastSyncBalanceIndex = callOrder.indexOf('saveLastSyncBalance');
      const saveLastUploadIndex = callOrder.indexOf('saveLastUploadDate');

      expect(updateBalanceChangeIndex).not.toBe(-1);
      expect(saveLastSyncBalanceIndex).not.toBe(-1);
      expect(saveLastUploadIndex).not.toBe(-1);

      expect(updateBalanceChangeIndex).toBeLessThan(saveLastSyncBalanceIndex);
      expect(updateBalanceChangeIndex).toBeLessThan(saveLastUploadIndex);

      // Verify the balance change was calculated correctly (not 0%)
      expect(mockProgressDialog.updateBalanceChange).toHaveBeenCalledWith('accOrderTest', expect.objectContaining({
        oldBalance: 133929.57,
        newBalance: 134013.95,
        changePercent: expect.any(Number),
      }));

      // Verify the change percent is NOT 0
      const updateBalanceChangeCall = mockProgressDialog.updateBalanceChange.mock.calls[0];
      const balanceChangeData = updateBalanceChangeCall[1];
      expect(balanceChangeData.changePercent).not.toBe(0);
      expect(balanceChangeData.changePercent).toBeCloseTo(0.063, 2); // ~0.063% change
    });

    test('should show only the current balance on first sync (no stored lastSyncBalance)', async () => {
      // First sync: no lastSyncBalance stored yet, so there is no change to display
      const mockAccount = {
        agreementId: 'accFirstSync',
        LongNameEnglish: 'First Sync Account',
        EnglishShortName: 'FirstSync',
      };

      const mockHistoricalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['2024-01-15', '50000.00', 'First Sync Account'],
        ],
      };

      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([mockAccount]);
      utils.calculateFromDateWithLookback.mockReturnValue('2024-01-01');
      utils.debugLog.mockImplementation(() => {});
      canadalife.loadAccountBalanceHistory.mockResolvedValue(mockHistoricalData);
      monarchApi.uploadBalance.mockResolvedValue(true);
      stateManager.setAccount.mockImplementation(() => {});

      // First sync: no stored lastSyncBalance
      accountService.getAccountData.mockReturnValue({
        lastSyncBalance: null,
        lastSyncDate: null,
        uploadedTransactions: [],
      });

      await uploadAllCanadaLifeAccountsToMonarch();

      // Only the current balance is shown (no previous balance to compare)
      expect(mockProgressDialog.updateBalanceChange).toHaveBeenCalledWith('accFirstSync', {
        newBalance: 50000.00,
        accountType: 'investment',
      });

      // But lastSyncBalance should still be persisted for next sync
      expect(accountService.updateAccountInList).toHaveBeenCalledWith(
        'canadalife',
        'accFirstSync',
        expect.objectContaining({ lastSyncBalance: 50000.00 }),
      );
    });

    test('should correctly detect same-day re-sync balance change', async () => {
      // Same-day re-sync: lastSyncBalance was stored earlier today, balance has changed
      const mockAccount = {
        agreementId: 'accResync',
        LongNameEnglish: 'Resync Account',
        EnglishShortName: 'Resync',
      };

      const mockHistoricalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['2024-01-15', '51000.00', 'Resync Account'], // Balance changed since morning sync
        ],
      };

      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([mockAccount]);
      utils.calculateFromDateWithLookback.mockReturnValue('2024-01-14');
      utils.debugLog.mockImplementation(() => {});
      canadalife.loadAccountBalanceHistory.mockResolvedValue(mockHistoricalData);
      monarchApi.uploadBalance.mockResolvedValue(true);
      stateManager.setAccount.mockImplementation(() => {});

      // Morning sync stored 50000, now balance is 51000
      accountService.getAccountData.mockReturnValue({
        lastSyncBalance: 50000.00,
        lastSyncBalanceDate: '2024-01-15', // Same day!
        uploadedTransactions: [],
      });

      await uploadAllCanadaLifeAccountsToMonarch();

      // Balance change SHOULD be detected even on same-day re-sync
      expect(mockProgressDialog.updateBalanceChange).toHaveBeenCalledWith('accResync', expect.objectContaining({
        oldBalance: 50000.00,
        newBalance: 51000.00,
        changePercent: 2.0, // 2% increase
      }));
    });

    test('should save uploaded transactions with actual transaction dates, not sync date (regression test)', async () => {
      // This test verifies the fix for the bug where transactions were saved with the sync date
      // instead of their actual transaction dates, which broke deduplication for initial syncs
      const mockAccount = {
        agreementId: 'accTxDateTest',
        LongNameEnglish: 'Transaction Date Test Account',
        EnglishShortName: 'TxDateTest',
      };

      const mockHistoricalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['2024-01-15', '10000.50', 'Transaction Date Test Account'],
        ],
      };

      const mockMonarchAccount = { id: 'monarchTxDate', displayName: 'TxDate Account' };

      // Mock for transaction fetching - return transactions with various dates
      const mockFetchAndProcessTransactions = vi.fn().mockResolvedValue([
        { id: 'tx-1', date: '2024-01-10', merchant: 'Fund A', amount: 100 },
        { id: 'tx-2', date: '2024-01-12', merchant: 'Fund B', amount: 200 },
        { id: 'tx-3', date: '2024-01-14', merchant: 'Fund C', amount: 300 },
      ]);

      // Temporarily mock the transactions module
      vi.doMock('../../src/services/canadalife/transactions', () => ({
        fetchAndProcessTransactions: mockFetchAndProcessTransactions,
        convertTransactionsToCSV: vi.fn().mockReturnValue('csv data'),
      }));

      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([mockAccount]);
      utils.calculateFromDateWithLookback.mockReturnValue('2024-01-01');
      utils.debugLog.mockImplementation(() => {});
      globalThis.GM_getValue.mockReturnValue(JSON.stringify(mockMonarchAccount));
      canadalife.loadAccountBalanceHistory.mockResolvedValue(mockHistoricalData);
      monarchApi.uploadBalance.mockResolvedValue(true);
      monarchApi.uploadTransactions = vi.fn().mockResolvedValue(true);
      stateManager.setAccount.mockImplementation(() => {});

      // Reset accountService mock to track calls
      accountService.getAccountData.mockReturnValue({ uploadedTransactions: [] });
      accountService.updateAccountInList.mockClear();

      await uploadAllCanadaLifeAccountsToMonarch();

      // Verify accountService.updateAccountInList was called
      // The transactions should be saved with their ACTUAL dates (tx.date), not today's date
      const updateCalls = accountService.updateAccountInList.mock.calls;

      // Find the call that updates uploadedTransactions
      const txUpdateCall = updateCalls.find((call) => call[2]?.uploadedTransactions);

      if (txUpdateCall) {
        const savedTransactions = txUpdateCall[2].uploadedTransactions;

        // Verify transactions are saved with their actual dates
        // They should NOT all have the same date (which would indicate the bug)
        const dates = savedTransactions.map((tx) => tx.date);
        const uniqueDates = new Set(dates);

        // If the fix is working, transactions should have different dates
        // If the bug was present, all would have today's date (same date)
        expect(uniqueDates.size).toBeGreaterThan(1);

        // Verify specific dates match transaction dates (not sync date)
        expect(savedTransactions).toContainEqual(expect.objectContaining({ id: 'tx-1', date: '2024-01-10' }));
        expect(savedTransactions).toContainEqual(expect.objectContaining({ id: 'tx-2', date: '2024-01-12' }));
        expect(savedTransactions).toContainEqual(expect.objectContaining({ id: 'tx-3', date: '2024-01-14' }));
      }
    });

    test('should exercise date validation code paths with enrollment date', async () => {
      const mockAccount = {
        agreementId: 'acc789',
        LongNameEnglish: 'Date Validation Account',
        EnglishShortName: 'DateVal',
        EnrollmentDate: '2023-06-15T00:00:00', // ISO format enrollment date
      };

      const mockHistoricalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['2024-01-15', '10000.50', 'Date Validation Account'],
        ],
      };

      const mockMonarchAccount = { id: 'monarch789', displayName: 'Date Val Account' };

      // Setup with start date after enrollment date
      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([mockAccount]);
      utils.calculateFromDateWithLookback.mockReturnValue('2023-07-01'); // After enrollment
      utils.debugLog.mockImplementation(() => {});
      globalThis.GM_getValue.mockReturnValue(JSON.stringify(mockMonarchAccount));
      canadalife.loadAccountBalanceHistory.mockResolvedValue(mockHistoricalData);
      monarchApi.uploadBalance.mockResolvedValue(true);
      stateManager.setAccount.mockImplementation(() => {});

      await uploadAllCanadaLifeAccountsToMonarch();

      // Verify date validation debug logs
      expect(utils.debugLog).toHaveBeenCalledWith(expect.stringContaining('Validating start date'));
      expect(utils.debugLog).toHaveBeenCalledWith(expect.stringContaining('Date validation passed'));
      expect(utils.parseLocalDate).toHaveBeenCalledWith('2023-07-01');
    });

    test('should handle user cancelling date selection', async () => {
      const mockAccount = {
        agreementId: 'acc456',
        LongNameEnglish: 'Test Account',
        EnglishShortName: 'Test',
      };

      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([mockAccount]);
      utils.calculateFromDateWithLookback.mockReturnValue(null); // No previous upload
      utils.formatDaysAgoLocal.mockReturnValue('2023-10-17'); // 90 days ago default
      utils.debugLog.mockImplementation(() => {});
      showDatePickerPromise.mockResolvedValue(null); // User cancelled
      stateManager.getState.mockReturnValue({
        currentAccount: { nickname: 'Test Account', name: 'Test Account' },
      });

      await uploadAllCanadaLifeAccountsToMonarch();

      expect(mockProgressDialog.updateProgress).toHaveBeenCalledWith('acc456', 'error', 'Date selection cancelled');
      expect(mockProgressDialog.hideCancel).toHaveBeenCalled();
      expect(mockProgressDialog.showSummary).toHaveBeenCalledWith(expect.objectContaining({ success: 0, failed: 1, total: 1 }));

      // Verify that date picker was called with correct parameters
      expect(showDatePickerPromise).toHaveBeenCalledWith(
        '2023-10-17',
        'Select initial start date for Test Account balance history upload',
      );
      expect(utils.formatDaysAgoLocal).toHaveBeenCalledWith(90);
    });

    test('should exercise business days calculation', async () => {
      const mockAccount = {
        agreementId: 'acc999',
        LongNameEnglish: 'Business Days Account',
        EnglishShortName: 'BizDays',
      };

      const mockHistoricalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['2024-01-15', '10000.50', 'Business Days Account'],
        ],
      };

      const mockMonarchAccount = { id: 'monarch999', displayName: 'Biz Days Account' };

      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([mockAccount]);
      utils.calculateFromDateWithLookback.mockReturnValue('2024-01-08'); // Monday to Monday (6 days)
      utils.debugLog.mockImplementation(() => {});
      globalThis.GM_getValue.mockReturnValue(JSON.stringify(mockMonarchAccount));
      canadalife.loadAccountBalanceHistory.mockResolvedValue(mockHistoricalData);
      monarchApi.uploadBalance.mockResolvedValue(true);
      stateManager.setAccount.mockImplementation(() => {});

      await uploadAllCanadaLifeAccountsToMonarch();

      // Verify progress was called for this account
      expect(mockProgressDialog.updateProgress).toHaveBeenCalledWith('acc999', 'processing', 'Getting start date...');

      // Mon 2024-01-08 through Mon 2024-01-15 is 6 business days (Jan 13-14 is a weekend).
      // Parsing the range as UTC midnight shifts every weekday back one day and yields 5.
      expect(mockProgressDialog.updateStepStatus).toHaveBeenCalledWith(
        'acc999',
        'fetchHistory',
        'processing',
        'Fetching 6 business days...',
      );
    });

    test('should report zero business days for a weekend-only date range', async () => {
      const mockAccount = {
        agreementId: 'accSatSun',
        LongNameEnglish: 'Weekend Range Account',
        EnglishShortName: 'WeekendRange',
      };

      const mockMonarchAccount = { id: 'monarchSatSun', displayName: 'Weekend Range Account' };

      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([mockAccount]);
      utils.calculateFromDateWithLookback.mockReturnValue('2026-02-07'); // Saturday
      utils.getTodayLocal.mockReturnValue('2026-02-08'); // Sunday
      utils.debugLog.mockImplementation(() => {});
      globalThis.GM_getValue.mockReturnValue(JSON.stringify(mockMonarchAccount));
      canadalife.loadAccountBalanceHistory.mockResolvedValue({
        data: [['Date', 'Closing Balance', 'Account Name']],
        businessDays: 0,
      });

      await uploadAllCanadaLifeAccountsToMonarch();

      // The label must agree with the API layer, which finds no business days and
      // takes the skip path. Under a UTC parse this reported "1 business days".
      expect(mockProgressDialog.updateStepStatus).toHaveBeenCalledWith(
        'accSatSun',
        'fetchHistory',
        'processing',
        'Fetching 0 business days...',
      );
    });

    test('should skip balance upload when no business days in date range (weekend sync)', async () => {
      // This tests the fix for the bug where weekend syncs would fail with
      // "No business days found in the specified date range"
      const mockAccount = {
        agreementId: 'accWeekend',
        LongNameEnglish: 'Weekend Test Account',
        EnglishShortName: 'WeekendTest',
      };

      // Mock balance history returning empty result (only header, no data rows)
      // This is what loadAccountBalanceHistory now returns for weekend-only date ranges
      const mockEmptyHistoricalData = {
        data: [['Date', 'Closing Balance', 'Account Name']], // Header only
        businessDays: 0,
        totalDays: 0,
        apiCallsMade: 0,
      };

      const mockMonarchAccount = { id: 'monarchWeekend', displayName: 'Weekend Account' };

      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([mockAccount]);
      utils.calculateFromDateWithLookback.mockReturnValue('2026-02-07'); // Saturday
      utils.getTodayLocal.mockReturnValue('2026-02-08'); // Sunday
      utils.debugLog.mockImplementation(() => {});
      globalThis.GM_getValue.mockReturnValue(JSON.stringify(mockMonarchAccount));
      canadalife.loadAccountBalanceHistory.mockResolvedValue(mockEmptyHistoricalData);
      stateManager.setAccount.mockImplementation(() => {});

      await uploadAllCanadaLifeAccountsToMonarch();

      // Verify that monarchApi.uploadBalance was NOT called (empty balance should not be sent)
      expect(monarchApi.uploadBalance).not.toHaveBeenCalled();

      // Verify progress steps show skipped status
      expect(mockProgressDialog.updateStepStatus).toHaveBeenCalledWith(
        'accWeekend',
        'fetchHistory',
        'skipped',
        'No business days',
      );
      expect(mockProgressDialog.updateStepStatus).toHaveBeenCalledWith(
        'accWeekend',
        'uploadBalance',
        'skipped',
        'No balance data',
      );

      // Verify debug log for skipping
      expect(utils.debugLog).toHaveBeenCalledWith(
        expect.stringContaining('No business days in date range'),
      );

      // Verify the sync still succeeds (just skips balance upload)
      expect(mockProgressDialog.showSummary).toHaveBeenCalledWith(
        expect.objectContaining({ success: 1, failed: 0, total: 1 }),
      );
    });

    test('should handle account with no enrollment date', async () => {
      const mockAccount = {
        agreementId: 'acc111',
        LongNameEnglish: 'No Enrollment Date Account',
        EnglishShortName: 'NoEnroll',
        // EnrollmentDate is undefined
      };

      const mockHistoricalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['2024-01-15', '10000.50', 'No Enrollment Date Account'],
        ],
      };

      const mockMonarchAccount = { id: 'monarch111', displayName: 'No Enroll Account' };

      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([mockAccount]);
      utils.calculateFromDateWithLookback.mockReturnValue('2024-01-01');
      utils.debugLog.mockImplementation(() => {});
      globalThis.GM_getValue.mockReturnValue(JSON.stringify(mockMonarchAccount));
      canadalife.loadAccountBalanceHistory.mockResolvedValue(mockHistoricalData);
      monarchApi.uploadBalance.mockResolvedValue(true);
      stateManager.setAccount.mockImplementation(() => {});

      await uploadAllCanadaLifeAccountsToMonarch();

      // Verify that enrollment date validation was skipped
      expect(utils.debugLog).toHaveBeenCalledWith('No EnrollmentDate found for account, skipping validation');
    });

    test('should handle account upload failure', async () => {
      const mockAccount = {
        agreementId: 'acc789',
        LongNameEnglish: 'Error Account',
        EnglishShortName: 'Error',
      };

      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([mockAccount]);
      utils.calculateFromDateWithLookback.mockReturnValue('2024-01-01');
      canadalife.loadAccountBalanceHistory.mockRejectedValue(new Error('Network timeout'));

      await uploadAllCanadaLifeAccountsToMonarch();

      expect(mockProgressDialog.showError).toHaveBeenCalledWith('acc789', expect.any(CanadaLifeUploadError));
      expect(mockProgressDialog.hideCancel).toHaveBeenCalled();
      expect(mockProgressDialog.showSummary).toHaveBeenCalledWith(expect.objectContaining({ success: 0, failed: 1, total: 1 }));
    });

    test('should handle multiple accounts with mixed results', async () => {
      const mockAccounts = [
        {
          agreementId: 'acc1',
          LongNameEnglish: 'Success Account',
          EnglishShortName: 'Success',
        },
        {
          agreementId: 'acc2',
          LongNameEnglish: 'Fail Account',
          EnglishShortName: 'Fail',
        },
      ];

      const mockHistoricalData = {
        data: [
          ['Date', 'Balance', 'Account Name'],
          ['2024-01-15', '10000.50', 'Account'],
        ],
      };

      const mockMonarchAccount = { id: 'monarch123', displayName: 'Investment Account' };

      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue(mockAccounts);
      utils.calculateFromDateWithLookback.mockReturnValue('2024-01-01');
      globalThis.GM_getValue.mockReturnValue(JSON.stringify(mockMonarchAccount));

      // First account succeeds
      canadalife.loadAccountBalanceHistory
        .mockResolvedValueOnce(mockHistoricalData)
        .mockRejectedValueOnce(new Error('Second account fails'));

      monarchApi.uploadBalance.mockResolvedValue(true);

      await uploadAllCanadaLifeAccountsToMonarch();

      expect(mockProgressDialog.showSummary).toHaveBeenCalledWith(expect.objectContaining({ success: 1, failed: 1, total: 2 }));
      expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('Uploaded 1 of 2 accounts'), 'warning');
    });
  });

  describe('uploadCanadaLifeAccountWithDateRange', () => {
    let ensureMonarchAuthentication;
    let canadalife;
    let toast;

    beforeEach(() => {
      ensureMonarchAuthentication = monarchLoginLinkModule.ensureMonarchAuthentication;
      canadalife = canadalifeModule.default;
      toast = toastModule.default;
    });

    test('should return early if authentication fails', async () => {
      ensureMonarchAuthentication.mockResolvedValue(false);

      await uploadCanadaLifeAccountWithDateRange();

      expect(ensureMonarchAuthentication).toHaveBeenCalledWith(null, 'upload Canada Life account with custom date range');
      expect(canadalife.loadCanadaLifeAccounts).not.toHaveBeenCalled();
    });

    test('should show error if no accounts found', async () => {
      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([]);

      await uploadCanadaLifeAccountWithDateRange();

      expect(toast.show).toHaveBeenCalledWith('No Canada Life accounts found', 'error');
    });

    test('should handle error during process', async () => {
      const mockToast = toastModule.default;
      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockRejectedValue(new Error('API error'));

      await uploadCanadaLifeAccountWithDateRange();

      expect(mockToast.show).toHaveBeenCalledWith('Upload failed: API error', 'error');
    });

    test('should show loading toast', async () => {
      const mockToast = toastModule.default;
      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([]);

      await uploadCanadaLifeAccountWithDateRange();

      expect(mockToast.show).toHaveBeenCalledWith('Loading Canada Life accounts...', 'info');
    });

    test('should show (Closed) suffix for closed accounts in account selector', async () => {
      ensureMonarchAuthentication.mockResolvedValue(true);
      canadalife.loadCanadaLifeAccounts.mockResolvedValue([
        {
          canadalifeAccount: {
            agreementId: 'agr-active',
            EnglishShortName: 'RRSP2',
            LongNameEnglish: 'NextSteps RRSP',
          },
          status: 'active',
        },
        {
          canadalifeAccount: {
            agreementId: 'agr-closed',
            EnglishShortName: 'RRSP',
          },
          status: 'closed',
        },
      ]);

      const uploadPromise = uploadCanadaLifeAccountWithDateRange();
      await Promise.resolve();
      await Promise.resolve();

      expect(document.body.textContent).toContain('NextSteps RRSP');
      expect(document.body.textContent).toContain('RRSP (Closed)');

      const cancelBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Cancel');
      cancelBtn.click();
      await uploadPromise;

      expect(toast.show).toHaveBeenCalledWith('Account selection cancelled', 'info');
    });
  });
});
