import { buildBalanceSeries, cashFlowsFromRows } from '../../../src/integrations/ia/sinks/monarch/balanceHistory';

const row = (kind, sign, amount, date = '2025-01-10') => ({ kind, sign, amount, date });

describe('cashFlowsFromRows', () => {
  it('keeps contributions as inflows and withdrawals and fees as outflows', () => {
    const flows = cashFlowsFromRows([
      row('transfer-in', 1, 100, '2025-01-01'),
      row('transfer-out', -1, 40, '2025-01-02'),
      row('fee', -1, 2.5, '2025-01-03'),
    ]);
    expect(flows).toEqual([
      { date: '2025-01-01', amount: 100 },
      { date: '2025-01-02', amount: -40 },
      { date: '2025-01-03', amount: -2.5 },
    ]);
  });

  it('ignores fund rows: they only move money between funds inside the plan', () => {
    const flows = cashFlowsFromRows([
      row('transfer-in', 1, 100),
      row('buy', -1, 60),
      row('buy', -1, 40),
      row('sell', 1, 10),
    ]);
    expect(flows).toEqual([{ date: '2025-01-10', amount: 100 }]);
  });

  it('uses the magnitude of the amount, whatever its stored sign', () => {
    expect(cashFlowsFromRows([row('transfer-out', -1, -40)])).toEqual([{ date: '2025-01-10', amount: -40 }]);
  });
});

describe('buildBalanceSeries', () => {
  describe('first sync (baseline 0)', () => {
    it('adds each contribution on its day and ends with the real balance today', () => {
      const series = buildBalanceSeries({
        currentBalance: 1000,
        flows: [
          { date: '2025-01-02', amount: 100 },
          { date: '2025-01-04', amount: 100 },
        ],
        baseline: null,
        fromDate: '2025-01-01',
        today: '2025-01-06',
      });
      expect(series).toEqual([
        { date: '2025-01-01', amount: 0 },
        { date: '2025-01-02', amount: 100 },
        { date: '2025-01-03', amount: 100 },
        { date: '2025-01-04', amount: 200 },
        { date: '2025-01-05', amount: 200 },
        { date: '2025-01-06', amount: 1000 },
      ]);
    });

    it('subtracts withdrawals', () => {
      const series = buildBalanceSeries({
        currentBalance: 500,
        flows: [
          { date: '2025-01-01', amount: 300 },
          { date: '2025-01-02', amount: -120 },
        ],
        baseline: null,
        fromDate: '2025-01-01',
        today: '2025-01-04',
      });
      expect(series.map((s) => s.amount)).toEqual([300, 180, 180, 500]);
    });

    it('sums several flows on one day', () => {
      const series = buildBalanceSeries({
        currentBalance: 9,
        flows: [
          { date: '2025-01-01', amount: 100 },
          { date: '2025-01-01', amount: 50 },
        ],
        baseline: null,
        fromDate: '2025-01-01',
        today: '2025-01-03',
      });
      expect(series[0]).toEqual({ date: '2025-01-01', amount: 150 });
    });

    it('does not mistake the sync day for a flow day: today is always the real balance', () => {
      const series = buildBalanceSeries({
        currentBalance: 777,
        flows: [{ date: '2025-01-03', amount: 100 }],
        baseline: null,
        fromDate: '2025-01-01',
        today: '2025-01-03',
      });
      expect(series.at(-1)).toEqual({ date: '2025-01-03', amount: 777 });
      expect(series.at(-2)).toEqual({ date: '2025-01-02', amount: 0 });
    });

    it('is just today when the start date is today', () => {
      expect(
        buildBalanceSeries({
          currentBalance: 50,
          flows: [],
          baseline: null,
          fromDate: '2025-01-03',
          today: '2025-01-03',
        }),
      ).toEqual([{ date: '2025-01-03', amount: 50 }]);
    });

    it('crosses month, year and leap-day boundaries without skipping or repeating days', () => {
      const series = buildBalanceSeries({
        currentBalance: 1,
        flows: [],
        baseline: null,
        fromDate: '2023-12-30',
        today: '2024-03-02',
      });
      const dates = series.map((s) => s.date);
      expect(new Set(dates).size).toBe(dates.length);
      expect(dates).toContain('2024-02-29');
      expect(dates).toContain('2024-01-01');
      expect(dates.length).toBe(64);
    });

    it('rounds away floating point noise', () => {
      const series = buildBalanceSeries({
        currentBalance: 1,
        flows: [
          { date: '2025-01-01', amount: 0.1 },
          { date: '2025-01-01', amount: 0.2 },
        ],
        baseline: null,
        fromDate: '2025-01-01',
        today: '2025-01-02',
      });
      expect(series[0].amount).toBe(0.3);
    });
  });

  describe('later syncs (baseline = previous sync)', () => {
    it('starts the day after the baseline and never emits the baseline day', () => {
      const series = buildBalanceSeries({
        currentBalance: 2000,
        flows: [{ date: '2025-01-12', amount: 100 }],
        baseline: { date: '2025-01-10', amount: 1500 },
        fromDate: '2025-01-05',
        today: '2025-01-14',
      });
      expect(series.map((s) => s.date)).toEqual(['2025-01-11', '2025-01-12', '2025-01-13', '2025-01-14']);
      expect(series.map((s) => s.amount)).toEqual([1500, 1600, 1600, 2000]);
    });

    it('does not count flows dated on or before the baseline day (already in the baseline)', () => {
      const series = buildBalanceSeries({
        currentBalance: 2000,
        flows: [
          { date: '2025-01-08', amount: 100 },
          { date: '2025-01-10', amount: 100 },
        ],
        baseline: { date: '2025-01-10', amount: 1500 },
        fromDate: '2025-01-05',
        today: '2025-01-12',
      });
      expect(series.map((s) => s.amount)).toEqual([1500, 2000]);
    });

    it('applies withdrawals on top of the baseline', () => {
      const series = buildBalanceSeries({
        currentBalance: 1000,
        flows: [{ date: '2025-01-11', amount: -250 }],
        baseline: { date: '2025-01-10', amount: 1500 },
        fromDate: '2025-01-10',
        today: '2025-01-13',
      });
      expect(series.map((s) => s.amount)).toEqual([1250, 1250, 1000]);
    });

    it('is just today when the previous sync was today', () => {
      expect(
        buildBalanceSeries({
          currentBalance: 1700,
          flows: [{ date: '2025-01-10', amount: 100 }],
          baseline: { date: '2025-01-10', amount: 1500 },
          fromDate: '2025-01-01',
          today: '2025-01-10',
        }),
      ).toEqual([{ date: '2025-01-10', amount: 1700 }]);
    });

    it('is just today when the previous sync was yesterday (nothing in between)', () => {
      expect(
        buildBalanceSeries({
          currentBalance: 1700,
          flows: [],
          baseline: { date: '2025-01-09', amount: 1500 },
          fromDate: '2025-01-01',
          today: '2025-01-10',
        }),
      ).toEqual([{ date: '2025-01-10', amount: 1700 }]);
    });

    it('is just today when the fetched window starts after the baseline (flows could be missing)', () => {
      expect(
        buildBalanceSeries({
          currentBalance: 2000,
          flows: [{ date: '2025-01-20', amount: 100 }],
          baseline: { date: '2025-01-10', amount: 1500 },
          fromDate: '2025-01-15',
          today: '2025-01-25',
        }),
      ).toEqual([{ date: '2025-01-25', amount: 2000 }]);
    });

    it('ignores flows dated in the future', () => {
      const series = buildBalanceSeries({
        currentBalance: 900,
        flows: [{ date: '2025-01-20', amount: 100 }],
        baseline: { date: '2025-01-10', amount: 800 },
        fromDate: '2025-01-10',
        today: '2025-01-12',
      });
      expect(series.map((s) => s.amount)).toEqual([800, 900]);
    });
  });
});
