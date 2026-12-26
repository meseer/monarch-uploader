/**
 * Tests for MBNA sync hooks
 */

import mbnaSyncHooks from '../../../src/integrations/mbna/sinks/monarch/syncHooks';
import { generatePendingTransactionId } from '../../../src/services/common/pendingReconciliation';
import * as balanceReconstructionModule from '../../../src/integrations/mbna/source/balanceReconstruction';
import * as balanceFormatterModule from '../../../src/integrations/mbna/sinks/monarch/balanceFormatter';

// ── Mocks ───────────────────────────────────────────────────

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
  stringSimilarity: vi.fn(() => 0),
  formatDate: vi.fn((date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }),
}));

vi.mock('../../../src/core/integrationCapabilities', () => ({
  INTEGRATIONS: { MBNA: 'mbna' },
}));

vi.mock('../../../src/mappers/merchant', () => ({
  applyMerchantMapping: vi.fn((name) => (name ? name.trim() : '')),
}));

vi.mock('../../../src/services/common/configStore', () => ({
  getCategoryMapping: vi.fn(() => null),
  setCategoryMapping: vi.fn(),
}));

vi.mock('../../../src/mappers/category', () => ({
  calculateAllCategorySimilarities: vi.fn(() => []),
}));

vi.mock('../../../src/ui/components/categorySelector', () => ({
  showMonarchCategorySelector: vi.fn(),
}));

vi.mock('../../../src/api/monarch', () => ({
  default: {
    getCategoriesAndGroups: vi.fn(() => Promise.resolve({ categories: [] })),
  },
}));

vi.mock('../../../src/services/common/accountService', () => ({
  default: {
    getAccountData: vi.fn(() => ({ skipCategorization: true })),
  },
}));

vi.mock('../../../src/integrations/mbna/source/balanceReconstruction', () => ({
  buildBalanceHistory: vi.fn(() => [{ date: '2024-01-10', balance: 100 }]),
}));

vi.mock('../../../src/integrations/mbna/sinks/monarch/balanceFormatter', () => ({
  formatBalanceHistoryForMonarch: vi.fn((history) => history.map((h) => ({ date: h.date, amount: -h.balance }))),
}));

// ── Tests ───────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
});

describe('MBNA SyncHooks', () => {
  describe('fetchTransactions', () => {
    it('should call api.getTransactions and return normalized result', async () => {
      const mockApi = {
        getTransactions: vi.fn(() =>
          Promise.resolve({
            allSettled: [{ referenceNumber: 'REF1', description: 'Amazon', amount: 42.5 }],
            allPending: [{ referenceNumber: 'TEMP', description: 'Starbucks', amount: 5.25 }],
            statements: [{ closingDate: '2024-01-01' }],
            currentCycle: { settled: [], pending: [] },
          }),
        ),
      };

      const result = await mbnaSyncHooks.fetchTransactions(mockApi, 'acc-1', '2024-01-01', {
        onProgress: vi.fn(),
      });

      expect(result.settled).toHaveLength(1);
      expect(result.pending).toHaveLength(1);
      expect(result.metadata.statements).toHaveLength(1);
      expect(result.metadata.currentCycle).toBeDefined();
    });

    it('should reverse MBNA newest-first lists to satisfy the oldest-first hook contract', async () => {
      // MBNA assembles current-cycle transactions first, then statements by
      // descending closing date, so its lists arrive newest-first.
      const mockApi = {
        getTransactions: vi.fn(() =>
          Promise.resolve({
            allSettled: [
              { referenceNumber: 'REF_NEW', transactionDate: '2024-01-20' },
              { referenceNumber: 'REF_MID', transactionDate: '2024-01-15' },
              { referenceNumber: 'REF_OLD', transactionDate: '2024-01-10' },
            ],
            allPending: [
              { referenceNumber: 'TEMP', transactionDate: '2024-01-22' },
              { referenceNumber: 'TEMP', transactionDate: '2024-01-21' },
            ],
            statements: [],
            currentCycle: { settled: [], pending: [] },
          }),
        ),
      };

      const result = await mbnaSyncHooks.fetchTransactions(mockApi, 'acc-1', '2024-01-01', {
        onProgress: vi.fn(),
      });

      expect(result.settled.map((t) => t.referenceNumber)).toEqual(['REF_OLD', 'REF_MID', 'REF_NEW']);
      expect(result.pending.map((t) => t.transactionDate)).toEqual(['2024-01-21', '2024-01-22']);
    });

    it('should not mutate the arrays returned by the API', async () => {
      const allSettled = [
        { referenceNumber: 'REF_NEW', transactionDate: '2024-01-20' },
        { referenceNumber: 'REF_OLD', transactionDate: '2024-01-10' },
      ];
      const mockApi = {
        getTransactions: vi.fn(() =>
          Promise.resolve({
            allSettled,
            allPending: [],
            statements: [],
            currentCycle: { settled: [], pending: [] },
          }),
        ),
      };

      await mbnaSyncHooks.fetchTransactions(mockApi, 'acc-1', '2024-01-01', { onProgress: vi.fn() });

      expect(allSettled.map((t) => t.referenceNumber)).toEqual(['REF_NEW', 'REF_OLD']);
    });

    it('should report an incomplete MBNA fetch so reconciliation can skip deletions', async () => {
      // `complete: false` means the statement list could not be read, so the feed
      // is the current cycle only — absence is not evidence of cancellation.
      const mockApi = {
        getTransactions: vi.fn(() =>
          Promise.resolve({
            allSettled: [{ referenceNumber: 'REF1' }],
            allPending: [],
            statements: [],
            currentCycle: { settled: [], pending: [] },
            complete: false,
          }),
        ),
      };

      const result = await mbnaSyncHooks.fetchTransactions(mockApi, 'acc-1', '2024-01-01', {
        onProgress: vi.fn(),
      });

      expect(result.sourceDataComplete).toBe(false);
    });

    it('should report a complete MBNA fetch as trustworthy', async () => {
      const mockApi = {
        getTransactions: vi.fn(() =>
          Promise.resolve({
            allSettled: [{ referenceNumber: 'REF1' }],
            allPending: [],
            statements: [{ closingDate: '2024-01-01' }],
            currentCycle: { settled: [], pending: [] },
            complete: true,
          }),
        ),
      };

      const result = await mbnaSyncHooks.fetchTransactions(mockApi, 'acc-1', '2024-01-01', {
        onProgress: vi.fn(),
      });

      expect(result.sourceDataComplete).toBe(true);
    });
  });

  describe('processTransactions', () => {
    it('should process settled and pending transactions', () => {
      const settled = [{ transactionDate: '2024-01-15', description: 'AMAZON', amount: 42.5, referenceNumber: 'REF1' }];
      const pending = [
        { transactionDate: '2024-01-16', description: 'STARBUCKS', amount: 5.25, generatedId: 'mbna-tx:abc123' },
      ];

      const result = mbnaSyncHooks.processTransactions(settled, pending, { includePending: true });

      expect(result.settled).toHaveLength(1);
      expect(result.pending).toHaveLength(1);
      // Amount should be negated (MBNA positive charge → Monarch negative)
      expect(result.settled[0].amount).toBe(-42.5);
    });

    it('should exclude pending when includePending is false', () => {
      const settled = [{ transactionDate: '2024-01-15', description: 'AMAZON', amount: 42.5, referenceNumber: 'REF1' }];
      const pending = [
        { transactionDate: '2024-01-16', description: 'STARBUCKS', amount: 5.25, generatedId: 'mbna-tx:abc123' },
      ];

      const result = mbnaSyncHooks.processTransactions(settled, pending, { includePending: false });

      expect(result.settled).toHaveLength(1);
      expect(result.pending).toHaveLength(0);
    });
  });

  describe('getSettledRefId', () => {
    it('should return referenceNumber', () => {
      expect(mbnaSyncHooks.getSettledRefId({ referenceNumber: 'REF123' })).toBe('REF123');
    });
  });

  describe('getPendingRefId', () => {
    it('should return pendingId', () => {
      expect(mbnaSyncHooks.getPendingRefId({ pendingId: 'mbna-tx:abc123' })).toBe('mbna-tx:abc123');
    });
  });

  describe('buildTransactionNotes', () => {
    it('should return empty string for settled without storeTransactionDetailsInNotes', () => {
      const tx = { isPending: false, referenceNumber: 'REF1' };
      expect(mbnaSyncHooks.buildTransactionNotes(tx, { storeTransactionDetailsInNotes: false })).toBe('');
    });

    it('should include referenceNumber for settled with storeTransactionDetailsInNotes', () => {
      const tx = { isPending: false, referenceNumber: 'REF1' };
      expect(mbnaSyncHooks.buildTransactionNotes(tx, { storeTransactionDetailsInNotes: true })).toBe('REF1');
    });

    it('should include pendingId for pending transactions', () => {
      const tx = { isPending: true, pendingId: 'mbna-tx:abc123def4567890' };
      expect(mbnaSyncHooks.buildTransactionNotes(tx, { storeTransactionDetailsInNotes: false })).toBe(
        'mbna-tx:abc123def4567890',
      );
    });
  });

  describe('getPendingIdFields', () => {
    it('should return ordered field values for hashing', () => {
      const tx = {
        transactionDate: '2024-01-15',
        description: 'Amazon.ca*RA6HH70U3 TORONTO ON',
        amount: 42.5,
        endingIn: '1234',
      };

      const fields = mbnaSyncHooks.getPendingIdFields(tx);

      expect(fields).toEqual([
        '2024-01-15',
        'Amazon.ca', // asterisk suffix stripped
        '42.5',
        '1234',
      ]);
    });

    it('should handle missing fields gracefully', () => {
      const tx = {};
      const fields = mbnaSyncHooks.getPendingIdFields(tx);

      expect(fields).toEqual(['', '', '', '']);
    });
  });

  // ── Frozen hash inputs ────────────────────────────────────
  //
  // These are tripwires, not behaviour tests. The hash they feed is written into
  // live Monarch transaction notes as a marker tag and persisted in
  // `uploadedTransactions`, so changing the field list, its order or its count
  // orphans every marker already in users' real data — and an orphaned marker is
  // not inert: pending reconciliation deletes a notes id it can no longer match,
  // destroying the user's categories, notes and splits.
  describe('getPendingIdFields — frozen hash inputs', () => {
    const FROZEN_TX = {
      transactionDate: '2024-03-04',
      description: 'TIM HORTONS #1234*ABC TORONTO ON',
      amount: 2.35,
      endingIn: '4321',
      referenceNumber: 'REF-AAA',
    };

    it('hashes the frozen fixture to its golden value', async () => {
      const id = await generatePendingTransactionId('mbna-tx', mbnaSyncHooks.getPendingIdFields(FROZEN_TX));

      // Golden value: sha256('2024-03-04|TIM HORTONS #1234|2.35|4321'), first 16 hex.
      // If this fails, the hash inputs changed — do not update the literal.
      expect(id).toBe('mbna-tx:12238cfeb480b2bd');
    });

    it('hashes exactly four fields, in this order', () => {
      const fields = mbnaSyncHooks.getPendingIdFields(FROZEN_TX);

      // The hash input is `fields.join('|')`, so both order and count are
      // load-bearing — asserting the array as a whole pins both.
      expect(fields).toHaveLength(4);
      expect(fields).toEqual(['2024-03-04', 'TIM HORTONS #1234', '2.35', '4321']);
    });

    it('does not hash referenceNumber, because pending IS referenceNumber === TEMP', () => {
      const fields = mbnaSyncHooks.getPendingIdFields(FROZEN_TX);

      // MBNA marks a transaction pending by setting referenceNumber to 'TEMP'.
      // The hash's whole job is to be equal for the pending and settled versions
      // of the same charge, so including referenceNumber would break
      // pending↔settled matching by construction. Collisions between two genuine
      // charges are handled downstream instead (see pendingReconciliation).
      expect(fields).not.toContain('REF-AAA');
      expect(fields).not.toContain('TEMP');

      const pendingVersion = { ...FROZEN_TX, referenceNumber: 'TEMP' };
      expect(mbnaSyncHooks.getPendingIdFields(pendingVersion)).toEqual(fields);
    });
  });

  describe('getSettledAmount', () => {
    it('should negate the raw amount', () => {
      expect(mbnaSyncHooks.getSettledAmount({ amount: 42.5 })).toBe(-42.5);
      expect(mbnaSyncHooks.getSettledAmount({ amount: -10 })).toBe(10);
    });

    it('should handle zero amount', () => {
      expect(mbnaSyncHooks.getSettledAmount({ amount: 0 })).toBe(-0);
    });
  });

  describe('buildBalanceHistory', () => {
    it('should call balance reconstruction and format for Monarch', () => {
      const { buildBalanceHistory } = balanceReconstructionModule;
      const { formatBalanceHistoryForMonarch } = balanceFormatterModule;

      const result = mbnaSyncHooks.buildBalanceHistory({
        currentBalance: 500,
        metadata: { statements: [{ closingDate: '2024-01-01' }], currentCycle: { settled: [] } },
        fromDate: '2023-12-01',
        invertBalance: false,
      });

      expect(buildBalanceHistory).toHaveBeenCalled();
      expect(formatBalanceHistoryForMonarch).toHaveBeenCalled();
      expect(result).toEqual([{ date: '2024-01-10', amount: -100 }]);
    });

    it('should skip formatting when invertBalance is true', () => {
      const { formatBalanceHistoryForMonarch } = balanceFormatterModule;

      const result = mbnaSyncHooks.buildBalanceHistory({
        currentBalance: 500,
        metadata: { statements: [{ closingDate: '2024-01-01' }], currentCycle: { settled: [] } },
        fromDate: '2023-12-01',
        invertBalance: true,
      });

      expect(formatBalanceHistoryForMonarch).not.toHaveBeenCalled();
      expect(result).toEqual([{ date: '2024-01-10', amount: 100 }]);
    });

    it('should return null when no history', () => {
      const { buildBalanceHistory } = balanceReconstructionModule;
      buildBalanceHistory.mockReturnValueOnce([]);

      const result = mbnaSyncHooks.buildBalanceHistory({
        currentBalance: 500,
        metadata: { statements: [], currentCycle: { settled: [] } },
        fromDate: '2023-12-01',
        invertBalance: false,
      });

      expect(result).toBeNull();
    });
  });

  describe('suggestStartDate', () => {
    it('should return date 30 days before oldest closing date', async () => {
      const mockApi = {
        getClosingDates: vi.fn(() => Promise.resolve(['2024-03-15', '2024-02-15', '2024-01-15'])),
      };

      const result = await mbnaSyncHooks.suggestStartDate(mockApi, 'acc-1');

      expect(result).not.toBeNull();
      expect(result.date).toBe('2023-12-16');
      expect(result.description).toBe('30 days before oldest statement');
    });

    it('should return null when no closing dates available', async () => {
      const mockApi = {
        getClosingDates: vi.fn(() => Promise.resolve([])),
      };

      const result = await mbnaSyncHooks.suggestStartDate(mockApi, 'acc-1');

      expect(result).toBeNull();
    });

    it('should return null when API call fails', async () => {
      const mockApi = {
        getClosingDates: vi.fn(() => Promise.reject(new Error('API error'))),
      };

      const result = await mbnaSyncHooks.suggestStartDate(mockApi, 'acc-1');

      expect(result).toBeNull();
    });
  });

  describe('buildAccountEntry', () => {
    it('should build account entry from raw account data', () => {
      const account = {
        accountId: '00240691635',
        endingIn: '4201',
        cardName: 'Amazon.ca Rewards Mastercard®',
        displayName: 'Amazon.ca Rewards Mastercard® (4201)',
      };

      const result = mbnaSyncHooks.buildAccountEntry(account);

      expect(result).toEqual({
        id: '00240691635',
        endingIn: '4201',
        cardName: 'Amazon.ca Rewards Mastercard®',
        nickname: 'Amazon.ca Rewards Mastercard® (4201)',
      });
    });

    it('should use fallback nickname when displayName is missing', () => {
      const account = {
        accountId: '123',
        endingIn: '9999',
        cardName: 'Test Card',
      };

      const result = mbnaSyncHooks.buildAccountEntry(account);

      expect(result).toEqual({
        id: '123',
        endingIn: '9999',
        cardName: 'Test Card',
        nickname: 'MBNA Card (9999)',
      });
    });
  });

  describe('resolveCategories', () => {
    it('should resolve categories (with skipCategorization)', async () => {
      const transactions = [
        { merchant: 'Amazon', autoCategory: null },
        { merchant: 'MBNA Credit Card Payment', autoCategory: 'Credit Card Payment' },
      ];

      const result = await mbnaSyncHooks.resolveCategories(transactions, 'acc-1');

      // With skipCategorization=true, non-auto should get Uncategorized
      expect(result).toHaveLength(2);
      expect(result[0].resolvedMonarchCategory).toBe('Uncategorized');
      expect(result[1].resolvedMonarchCategory).toBe('Credit Card Payment');
    });
  });
});
