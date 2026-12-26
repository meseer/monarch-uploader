/**
 * Tests for Rogers Bank balance reconstruction
 *
 * Balances are in Rogers' sign: the amount owed, positive.
 */

import { reconstructBalanceHistory } from '../../../src/integrations/rogersbank/source/balanceReconstruction';

vi.mock('../../../src/core/utils', async (importOriginal) => ({
  ...(await importOriginal()),
  debugLog: vi.fn(),
}));

const settled = (date, value) => ({ date, amount: { value: String(value) }, activityStatus: 'APPROVED' });

describe('reconstructBalanceHistory', () => {
  test("adds each day's activity to a running balance, one entry per day", () => {
    const history = reconstructBalanceHistory({
      settled: [settled('2026-01-02', 100), settled('2026-01-02', 25.5), settled('2026-01-04', -50)],
      fromDate: '2026-01-01',
      toDate: '2026-01-04',
      currentBalance: 75.5,
      today: '2026-01-04',
    });

    expect(history).toEqual([
      { date: '2026-01-01', amount: 0 },
      { date: '2026-01-02', amount: 125.5 },
      { date: '2026-01-03', amount: 125.5 },
      { date: '2026-01-04', amount: 75.5 },
    ]);
  });

  test('shifts the history so today matches the reported balance, from the first day with a balance', () => {
    const history = reconstructBalanceHistory({
      settled: [settled('2026-01-02', 100)],
      fromDate: '2026-01-01',
      toDate: '2026-01-03',
      currentBalance: 300,
      today: '2026-01-03',
    });

    expect(history).toEqual([
      { date: '2026-01-01', amount: 0 },
      { date: '2026-01-02', amount: 300 },
      { date: '2026-01-03', amount: 300 },
    ]);
  });

  test('aligns to the last day when today is outside the range, and rounds to cents', () => {
    const history = reconstructBalanceHistory({
      settled: [
        settled('2026-01-01', 0.1),
        settled('2026-01-01', 0.2),
        { date: '2026-01-02' },
        { amount: { value: '5' } },
      ],
      fromDate: '2026-01-01',
      toDate: '2026-01-02',
      currentBalance: 1.3,
      today: '2026-02-01',
    });

    expect(history).toEqual([
      { date: '2026-01-01', amount: 1.3 },
      { date: '2026-01-02', amount: 1.3 },
    ]);
  });

  test('treats an amount that is not a number as zero', () => {
    const history = reconstructBalanceHistory({
      settled: [settled('2026-01-01', 'n/a')],
      fromDate: '2026-01-01',
      toDate: '2026-01-01',
      currentBalance: 0,
      today: '2026-01-01',
    });

    expect(history).toEqual([{ date: '2026-01-01', amount: 0 }]);
  });

  test('returns nothing for an empty range', () => {
    expect(
      reconstructBalanceHistory({
        settled: [],
        fromDate: '2026-01-05',
        toDate: '2026-01-01',
        currentBalance: 10,
      }),
    ).toEqual([]);
  });
});
