/**
 * Tests for Balance Upload Service
 */

import {
  generateBalanceCSV,
  generateBalanceHistoryCSV,
  applyBalanceSign,
  uploadSingleDayBalance,
  uploadBalanceHistory,
  executeBalanceUploadStep,
} from '../../../src/services/common/balanceUpload';

// Mock dependencies
vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
  getTodayLocal: vi.fn(() => '2025-02-17'),
  saveLastUploadDate: vi.fn(),
}));

vi.mock('../../../src/api/monarch', () => ({
  default: {
    uploadBalance: vi.fn(),
  },
}));

vi.mock('../../../src/services/common/accountService', () => ({
  default: {
    getAccountData: vi.fn(() => null),
    updateAccountInList: vi.fn(),
  },
}));

import monarchApi from '../../../src/api/monarch';
import { saveLastUploadDate } from '../../../src/core/utils';
import accountService from '../../../src/services/common/accountService';

describe('Balance Upload Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    accountService.getAccountData.mockReturnValue(null);
  });

  describe('generateBalanceCSV', () => {
    it('should generate CSV with provided date', () => {
      const csv = generateBalanceCSV(-1500.5, 'My Card', '2025-01-15');

      expect(csv).toContain('"Date","Total Equity","Account Name"');
      expect(csv).toContain('"2025-01-15","-1500.5","My Card"');
    });

    it('should use today when no date provided', () => {
      const csv = generateBalanceCSV(100, 'Account');

      expect(csv).toContain('"2025-02-17","100","Account"');
    });

    it('should handle zero balance', () => {
      const csv = generateBalanceCSV(0, 'Account', '2025-01-01');

      expect(csv).toContain('"2025-01-01","0","Account"');
    });
  });

  describe('generateBalanceHistoryCSV', () => {
    it('should generate CSV with multiple entries', () => {
      const history = [
        { date: '2025-01-01', amount: -100 },
        { date: '2025-01-02', amount: -200 },
        { date: '2025-01-03', amount: -150 },
      ];

      const csv = generateBalanceHistoryCSV(history, 'My Card');

      expect(csv).toContain('"Date","Total Equity","Account Name"');
      expect(csv).toContain('"2025-01-01","-100","My Card"');
      expect(csv).toContain('"2025-01-02","-200","My Card"');
      expect(csv).toContain('"2025-01-03","-150","My Card"');
    });

    it('should handle empty history', () => {
      const csv = generateBalanceHistoryCSV([], 'Account');

      expect(csv).toBe('"Date","Total Equity","Account Name"\n');
    });
  });

  describe('applyBalanceSign', () => {
    it('should negate balance by default (credit card convention)', () => {
      expect(applyBalanceSign(1500)).toBe(-1500);
    });

    it('should keep positive when invertBalance is true', () => {
      expect(applyBalanceSign(1500, true)).toBe(1500);
    });

    it('should handle zero', () => {
      expect(applyBalanceSign(0)).toBe(-0);
      expect(applyBalanceSign(0, true)).toBe(0);
    });

    it('should handle negative raw balance', () => {
      expect(applyBalanceSign(-500)).toBe(500);
      expect(applyBalanceSign(-500, true)).toBe(-500);
    });

    it('should return null for null input', () => {
      expect(applyBalanceSign(null)).toBeNull();
    });

    it('should return null for undefined input', () => {
      expect(applyBalanceSign(undefined)).toBeNull();
    });
  });

  describe('uploadSingleDayBalance', () => {
    it('should upload balance CSV to Monarch', async () => {
      monarchApi.uploadBalance.mockResolvedValue(true);

      const result = await uploadSingleDayBalance({
        monarchAccountId: 'monarch-1',
        balance: -1500,
        accountName: 'My Card',
        date: '2025-01-15',
      });

      expect(result).toBe(true);
      expect(monarchApi.uploadBalance).toHaveBeenCalledWith(
        'monarch-1',
        expect.stringContaining('"2025-01-15","-1500","My Card"'),
        '2025-01-15',
        '2025-01-15',
      );
    });

    it('should use today when no date provided', async () => {
      monarchApi.uploadBalance.mockResolvedValue(true);

      await uploadSingleDayBalance({
        monarchAccountId: 'monarch-1',
        balance: -100,
        accountName: 'Card',
      });

      expect(monarchApi.uploadBalance).toHaveBeenCalledWith(
        'monarch-1',
        expect.any(String),
        '2025-02-17',
        '2025-02-17',
      );
    });
  });

  describe('uploadBalanceHistory', () => {
    it('should upload history CSV with date range', async () => {
      monarchApi.uploadBalance.mockResolvedValue(true);
      const history = [
        { date: '2025-01-01', amount: -100 },
        { date: '2025-01-02', amount: -200 },
      ];

      const result = await uploadBalanceHistory({
        monarchAccountId: 'monarch-1',
        balanceHistory: history,
        accountName: 'My Card',
        fromDate: '2025-01-01',
        toDate: '2025-01-02',
      });

      expect(result).toBe(true);
      expect(monarchApi.uploadBalance).toHaveBeenCalledWith(
        'monarch-1',
        expect.stringContaining('"2025-01-01","-100","My Card"'),
        '2025-01-01',
        '2025-01-02',
      );
    });
  });

  describe('executeBalanceUploadStep', () => {
    let mockProgressDialog;

    beforeEach(() => {
      mockProgressDialog = {
        updateStepStatus: vi.fn(),
        updateBalanceChange: vi.fn(),
      };
      monarchApi.uploadBalance.mockResolvedValue(true);
    });

    it('should skip when balance is null', async () => {
      const result = await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: null,
        progressDialog: mockProgressDialog,
      });

      expect(result.success).toBe(true);
      expect(result.message).toBe('Not available');
      expect(result.monarchBalance).toBeNull();
      expect(mockProgressDialog.updateStepStatus).toHaveBeenCalledWith('acc-1', 'balance', 'skipped', 'Not available');
    });

    it('should upload single-day balance on regular sync', async () => {
      const result = await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 1500,
        progressDialog: mockProgressDialog,
      });

      expect(result.success).toBe(true);
      expect(result.monarchBalance).toBe(-1500);
      expect(monarchApi.uploadBalance).toHaveBeenCalled();
    });

    it('never moves lastSyncDate, which only the caller can judge', async () => {
      // The step runs before transactions; moving the date here would skip
      // their window on the next sync if a later step failed.
      await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 1500,
        progressDialog: mockProgressDialog,
      });

      expect(saveLastUploadDate).not.toHaveBeenCalled();
      expect(accountService.updateAccountInList).not.toHaveBeenCalledWith(
        'mbna',
        'acc-1',
        expect.objectContaining({ lastSyncDate: expect.anything() }),
      );
    });

    it('should persist lastSyncBalance after successful single-day upload', async () => {
      await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 1500,
        progressDialog: mockProgressDialog,
      });

      expect(accountService.updateAccountInList).toHaveBeenCalledWith('mbna', 'acc-1', {
        lastSyncBalance: -1500,
        lastSyncBalanceDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      });
    });

    it('should persist lastSyncBalance after successful history upload', async () => {
      const history = [
        { date: '2025-01-01', amount: -100 },
        { date: '2025-01-02', amount: -200 },
      ];

      await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 200,
        reconstructBalance: true,
        balanceHistory: history,
        fromDate: '2025-01-01',
        progressDialog: mockProgressDialog,
      });

      expect(accountService.updateAccountInList).toHaveBeenCalledWith('mbna', 'acc-1', {
        lastSyncBalance: -200,
        lastSyncBalanceDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      });
    });

    it('should pass fallback balance change data when no previous sync data', async () => {
      accountService.getAccountData.mockReturnValue(null);

      await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 1500,
        progressDialog: mockProgressDialog,
      });

      expect(mockProgressDialog.updateBalanceChange).toHaveBeenCalledWith('acc-1', {
        newBalance: -1500,
      });
    });

    it('should apply invertBalance on regular sync', async () => {
      const result = await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 1500,
        invertBalance: true,
        progressDialog: mockProgressDialog,
      });

      expect(result.monarchBalance).toBe(1500);
    });

    it('should upload balance history on first sync with reconstruction', async () => {
      const history = [
        { date: '2025-01-01', amount: -100 },
        { date: '2025-01-02', amount: -200 },
      ];

      const result = await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 200,
        isFirstSync: true,
        reconstructBalance: true,
        balanceHistory: history,
        fromDate: '2025-01-01',
        progressDialog: mockProgressDialog,
      });

      expect(result.success).toBe(true);
      expect(result.message).toBe('2 days');
      expect(mockProgressDialog.updateBalanceChange).toHaveBeenCalled();
    });

    it('should report calendar day span not data point count for balance history', async () => {
      // Simulates real scenario: 5 data points spanning ~365 days
      const history = [
        { date: '2025-01-15', amount: -800 },
        { date: '2025-04-15', amount: -900 },
        { date: '2025-07-15', amount: -1000 },
        { date: '2025-10-15', amount: -1100 },
        { date: '2026-01-15', amount: -1200 },
      ];

      const result = await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 1200,
        reconstructBalance: true,
        balanceHistory: history,
        fromDate: '2025-01-15',
        progressDialog: mockProgressDialog,
      });

      expect(result.success).toBe(true);
      // Should be ~366 days (Jan 15 2025 → Jan 15 2026), NOT "5 days"
      expect(result.message).toBe('366 days');
      expect(mockProgressDialog.updateStepStatus).toHaveBeenCalledWith('acc-1', 'balance', 'success', '366 days');
    });

    it('should upload balance history on subsequent sync when reconstructBalance is true', async () => {
      const history = [
        { date: '2025-02-14', amount: -110 },
        { date: '2025-02-15', amount: -120 },
        { date: '2025-02-16', amount: -130 },
      ];

      const result = await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 130,
        isFirstSync: false,
        reconstructBalance: true,
        balanceHistory: history,
        fromDate: '2025-02-14',
        progressDialog: mockProgressDialog,
      });

      expect(result.success).toBe(true);
      expect(result.message).toBe('3 days');
      expect(monarchApi.uploadBalance).toHaveBeenCalled();
    });

    it('should skip when reconstruction has empty history', async () => {
      const result = await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 200,
        isFirstSync: true,
        reconstructBalance: true,
        balanceHistory: [],
        progressDialog: mockProgressDialog,
      });

      expect(result.success).toBe(true);
      expect(result.message).toBe('No history data');
    });

    it('should handle upload failure on regular sync', async () => {
      monarchApi.uploadBalance.mockResolvedValue(false);

      const result = await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 1500,
        progressDialog: mockProgressDialog,
      });

      expect(result.success).toBe(false);
      expect(result.message).toBe('Upload failed');
      expect(saveLastUploadDate).not.toHaveBeenCalled();
    });

    it('should handle upload failure on history reconstruction', async () => {
      monarchApi.uploadBalance.mockResolvedValue(false);
      const history = [{ date: '2025-01-01', amount: -100 }];

      const result = await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 100,
        isFirstSync: true,
        reconstructBalance: true,
        balanceHistory: history,
        progressDialog: mockProgressDialog,
      });

      expect(result.success).toBe(false);
      expect(result.message).toBe('Upload failed');
    });

    it('should work without progress dialog', async () => {
      const result = await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 1500,
      });

      expect(result.success).toBe(true);
      expect(result.monarchBalance).toBe(-1500);
    });

    it('should format success message with dollar amount', async () => {
      const result = await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 1500.75,
        progressDialog: mockProgressDialog,
      });

      expect(result.message).toBe('$1,500.75');
    });

    it('should not persist lastSyncBalance on upload failure', async () => {
      monarchApi.uploadBalance.mockResolvedValue(false);

      await executeBalanceUploadStep({
        integrationId: 'mbna',
        sourceAccountId: 'acc-1',
        monarchAccountId: 'monarch-1',
        accountName: 'Card',
        currentBalance: 1500,
        progressDialog: mockProgressDialog,
      });

      expect(accountService.updateAccountInList).not.toHaveBeenCalled();
    });
  });

  describe('executeBalanceUploadStep balance change summary', () => {
    let mockProgressDialog;
    let store;

    // A stateful store: a baseline read after this sync's save would see the new balance.
    beforeEach(() => {
      store = {};
      accountService.getAccountData.mockImplementation(() => ({ ...store }));
      accountService.updateAccountInList.mockImplementation((_id, _acc, updates) => {
        Object.assign(store, updates);
        return true;
      });
      mockProgressDialog = { updateStepStatus: vi.fn(), updateBalanceChange: vi.fn() };
      monarchApi.uploadBalance.mockResolvedValue(true);
    });

    afterEach(() => {
      accountService.getAccountData.mockReset();
      accountService.getAccountData.mockReturnValue(null);
      accountService.updateAccountInList.mockReset();
    });

    const baseParams = () => ({
      integrationId: 'mbna',
      sourceAccountId: 'acc-1',
      monarchAccountId: 'monarch-1',
      accountName: 'Card',
      progressDialog: mockProgressDialog,
    });

    it('compares a single-day upload against the balance stored before it', async () => {
      store = { lastSyncBalance: -1000, lastSyncBalanceDate: '2025-02-10', lastSyncDate: '2025-02-10' };

      const result = await executeBalanceUploadStep({
        ...baseParams(),
        currentBalance: 1100,
        summaryAccountType: 'credit',
      });

      const data = mockProgressDialog.updateBalanceChange.mock.calls[0][1];
      expect(data).toEqual({
        oldBalance: -1000,
        newBalance: -1100,
        lastUploadDate: '2025-02-10',
        changePercent: expect.any(Number),
        accountType: 'credit',
      });
      expect(result.balanceChange).toEqual(data);
      expect(data.changePercent).toBeCloseTo(-10, 5);
      expect(store.lastSyncBalance).toBe(-1100);
      expect(store.lastSyncBalanceDate).toBe('2025-02-17');
    });

    it('compares a history upload against the balance stored before it', async () => {
      store = { lastSyncBalance: 9000, lastSyncBalanceDate: '2025-02-01' };

      await executeBalanceUploadStep({
        ...baseParams(),
        currentBalance: 9900,
        invertBalance: true,
        reconstructBalance: true,
        balanceHistory: [
          { date: '2025-02-01', amount: 9000 },
          { date: '2025-02-17', amount: 9900 },
        ],
        fromDate: '2025-02-01',
        summaryAccountType: 'investment',
      });

      const data = mockProgressDialog.updateBalanceChange.mock.calls[0][1];
      expect(data).toMatchObject({
        oldBalance: 9000,
        newBalance: 9900,
        lastUploadDate: '2025-02-01',
        accountType: 'investment',
      });
      expect(data.changePercent).toBeCloseTo(10, 5);
    });

    it('does not use lastSyncDate to date a baseline saved without its own date', async () => {
      store = { lastSyncBalance: -1000, lastSyncDate: '2025-02-10' };

      await executeBalanceUploadStep({ ...baseParams(), currentBalance: 1100 });

      expect(mockProgressDialog.updateBalanceChange).toHaveBeenCalledWith('acc-1', { newBalance: -1100 });
    });

    it('does not report a balance change when the upload fails', async () => {
      store = { lastSyncBalance: -1000, lastSyncBalanceDate: '2025-02-10' };
      monarchApi.uploadBalance.mockResolvedValue(false);

      await executeBalanceUploadStep({ ...baseParams(), currentBalance: 1100 });

      expect(mockProgressDialog.updateBalanceChange).not.toHaveBeenCalled();
      expect(store.lastSyncBalance).toBe(-1000);
    });

    it('uploads without a progress dialog', async () => {
      const result = await executeBalanceUploadStep({ ...baseParams(), progressDialog: null, currentBalance: 50 });

      expect(result.success).toBe(true);
      expect(store.lastSyncBalance).toBe(-50);
    });
  });
});
