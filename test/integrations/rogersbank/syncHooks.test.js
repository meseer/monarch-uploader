/**
 * Tests for the Rogers Bank sync hooks
 */

import syncHooks from '../../../src/integrations/rogersbank/sinks/monarch/syncHooks';
import {
  getSettledDedupKey,
  getSettledAmount,
  buildTransactionNotes,
  buildSettledNotes,
} from '../../../src/integrations/rogersbank/sinks/monarch/transactions';
import { extractRogersCardholder } from '../../../src/integrations/rogersbank/source/cardholderExtractor';

vi.mock('../../../src/core/utils', async (importOriginal) => ({
  ...(await importOriginal()),
  debugLog: vi.fn(),
}));

vi.mock('../../../src/ui/toast', () => ({
  default: { show: vi.fn() },
}));

vi.mock('../../../src/integrations/rogersbank/sinks/monarch/categories', () => ({
  resolveRogersCategories: vi.fn(async (transactions) =>
    transactions.map((tx) => ({ ...tx, resolvedMonarchCategory: 'Shopping' })),
  ),
}));

import toast from '../../../src/ui/toast';
import { resolveRogersCategories } from '../../../src/integrations/rogersbank/sinks/monarch/categories';
import { getPendingIdFields } from '../../../src/integrations/rogersbank/source/transactions';

const settled = (referenceNumber, date, value) => ({
  referenceNumber,
  date,
  amount: { value: String(value) },
  activityStatus: 'APPROVED',
});

function createApiMock(overrides = {}) {
  return {
    getTransactions: vi.fn().mockResolvedValue({ transactions: [], totalCount: 0, truncated: false }),
    getAccountDetails: vi.fn().mockResolvedValue({ balance: 0, creditLimit: null, openedDate: '2020-05-01' }),
    ...overrides,
  };
}

describe('Rogers Bank sync hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 1, 10, 12));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('wires the shared mapping helpers', () => {
    expect(syncHooks.getSettledRefId).toBe(getSettledDedupKey);
    expect(syncHooks.getPendingIdFields).toBe(getPendingIdFields);
    expect(syncHooks.getSettledAmount).toBe(getSettledAmount);
    expect(syncHooks.buildTransactionNotes).toBe(buildTransactionNotes);
    expect(syncHooks.buildSettledNotes).toBe(buildSettledNotes);
    expect(syncHooks.extractCardholder).toBe(extractRogersCardholder);
  });

  test('getPendingRefId returns the pending ID, or an empty string', () => {
    expect(syncHooks.getPendingRefId({ pendingId: 'rb-tx:abc' })).toBe('rb-tx:abc');
    expect(syncHooks.getPendingRefId({})).toBe('');
  });

  test('processTransactions normalizes settled and pending activities', () => {
    const result = syncHooks.processTransactions([settled('R1', '2026-02-01', 5)], [], { includePending: true });

    expect(result.settled[0]).toEqual(expect.objectContaining({ referenceNumber: 'R1', amount: -5 }));
  });

  test('resolveCategories delegates with the account ID', async () => {
    const result = await syncHooks.resolveCategories([{ bankCategory: 'X' }], 'acc-1');

    expect(resolveRogersCategories).toHaveBeenCalledWith([{ bankCategory: 'X' }], 'acc-1');
    expect(result[0].resolvedMonarchCategory).toBe('Shopping');
  });

  describe('fetchTransactions', () => {
    test('fetches up to the end of the month and returns activities oldest first', async () => {
      const pendingTx = { activityStatus: 'PENDING', date: '2026-02-09' };
      const api = createApiMock({
        getTransactions: vi.fn().mockResolvedValue({
          transactions: [pendingTx, settled('R2', '2026-02-05', 20), settled('R1', '2026-02-01', 10)],
          totalCount: 3,
          truncated: false,
        }),
      });
      const onProgress = vi.fn();

      const result = await syncHooks.fetchTransactions(api, 'acc-1', '2026-02-01', { onProgress });

      expect(api.getTransactions).toHaveBeenCalledWith('acc-1', '2026-02-01', '2026-02-28');
      expect(onProgress).toHaveBeenCalledWith('Fetching transactions...');
      expect(result.settled.map((tx) => tx.referenceNumber)).toEqual(['R1', 'R2']);
      expect(result.pending).toEqual([pendingTx]);
      expect(result.metadata).toEqual({ settled: result.settled, truncated: false });
      expect(result.sourceDataComplete).toBe(true);
      expect(toast.show).not.toHaveBeenCalled();
    });

    test('warns and reports incomplete data when the API limit is reached', async () => {
      const api = createApiMock({
        getTransactions: vi.fn().mockResolvedValue({ transactions: [], totalCount: 1000, truncated: true }),
      });

      const result = await syncHooks.fetchTransactions(api, 'acc-1', '2020-01-01', { onProgress: vi.fn() });

      expect(result.sourceDataComplete).toBe(false);
      expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('maximum of 1000 transactions'), 'warning');
    });
  });

  describe('buildBalanceHistory', () => {
    const metadata = { settled: [settled('R1', '2026-02-09', 40)], truncated: false };
    const base = { currentBalance: 100, metadata, fromDate: '2026-02-08', today: '2026-02-10', firstSync: true };

    test("reconstructs the first sync's history in the orchestrator's sign", () => {
      expect(syncHooks.buildBalanceHistory({ ...base, invertBalance: true })).toEqual([
        { date: '2026-02-08', amount: 0 },
        { date: '2026-02-09', amount: 100 },
        { date: '2026-02-10', amount: 100 },
      ]);
      expect(syncHooks.buildBalanceHistory({ ...base, invertBalance: false })).toEqual([
        { date: '2026-02-08', amount: -0 },
        { date: '2026-02-09', amount: -100 },
        { date: '2026-02-10', amount: -100 },
      ]);
    });

    test('defaults to today when no date is given', () => {
      const history = syncHooks.buildBalanceHistory({ ...base, today: undefined, invertBalance: true });

      expect(history.at(-1)).toEqual({ date: '2026-02-10', amount: 100 });
    });

    test("returns only today's balance after the first sync", () => {
      expect(syncHooks.buildBalanceHistory({ ...base, firstSync: false, invertBalance: true })).toEqual([
        { date: '2026-02-10', amount: 100 },
      ]);
      expect(
        syncHooks.buildBalanceHistory({ ...base, firstSync: false, today: undefined, invertBalance: false }),
      ).toEqual([{ date: '2026-02-10', amount: -100 }]);
    });

    test('returns nothing without a balance or with an empty range', () => {
      expect(syncHooks.buildBalanceHistory({ ...base, currentBalance: null, invertBalance: true })).toBeNull();
      expect(syncHooks.buildBalanceHistory({ ...base, currentBalance: undefined, invertBalance: true })).toBeNull();
      expect(syncHooks.buildBalanceHistory({ ...base, fromDate: '2026-03-01', invertBalance: true })).toBeNull();
    });
  });

  describe('suggestStartDate', () => {
    test('suggests the account open date', async () => {
      await expect(syncHooks.suggestStartDate(createApiMock(), 'acc-1')).resolves.toEqual({
        date: '2020-05-01',
        description: 'Account open date',
      });
    });

    test('suggests nothing when the open date is unknown or cannot be read', async () => {
      const noDate = createApiMock({
        getAccountDetails: vi.fn().mockResolvedValue({ balance: 0, creditLimit: null, openedDate: null }),
      });
      const failing = createApiMock({ getAccountDetails: vi.fn().mockRejectedValue(new Error('expired')) });

      await expect(syncHooks.suggestStartDate(noDate, 'acc-1')).resolves.toBeNull();
      await expect(syncHooks.suggestStartDate(failing, 'acc-1')).resolves.toBeNull();
    });
  });

  test('buildAccountEntry stores the legacy account shape', () => {
    expect(syncHooks.buildAccountEntry({ accountId: 'acc-1', displayName: 'Example Mastercard' })).toEqual({
      id: 'acc-1',
      nickname: 'Example Mastercard',
    });
  });
});
