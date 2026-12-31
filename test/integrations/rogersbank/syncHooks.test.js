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

vi.mock('../../../src/integrations/rogersbank/sinks/monarch/categories', () => ({
  resolveRogersCategories: vi.fn(async (transactions) =>
    transactions.map((tx) => ({ ...tx, resolvedMonarchCategory: 'Shopping' })),
  ),
}));

import { resolveRogersCategories } from '../../../src/integrations/rogersbank/sinks/monarch/categories';
import { getPendingIdFields } from '../../../src/integrations/rogersbank/source/transactions';

const settled = (referenceNumber, date, value) => ({
  referenceNumber,
  date,
  amount: { value: String(value) },
  activityStatus: 'APPROVED',
});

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

  describe('buildBalanceHistory', () => {
    const metadata = { settled: [settled('R1', '2026-02-09', 40)] };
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

  test('buildAccountEntry stores the legacy account shape', () => {
    expect(syncHooks.buildAccountEntry({ accountId: 'acc-1', displayName: 'Example Mastercard' })).toEqual({
      id: 'acc-1',
      nickname: 'Example Mastercard',
    });
  });
});
