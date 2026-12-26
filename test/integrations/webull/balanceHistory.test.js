import { describe, it, expect } from 'vitest';
import { buildBalanceSeries, cashFlowsFromRows } from '../../../src/integrations/webull/sinks/monarch/balanceHistory';

describe('webull balanceHistory', () => {
  it('extracts transfers and trade fees as external cash flows', () => {
    const flows = cashFlowsFromRows([
      { kind: 'transfer', date: '2026-05-02', amount: 5000, fee: 0 },
      { kind: 'transfer', date: '2026-05-04', amount: -1000, fee: 0 },
      { kind: 'trade', date: '2026-05-03', amount: -2500.5, fee: 0.5 },
      { kind: 'trade', date: '2026-05-05', amount: 1200, fee: 0 },
    ]);
    expect(flows).toEqual([
      { date: '2026-05-02', amount: 5000 },
      { date: '2026-05-04', amount: -1000 },
      { date: '2026-05-03', amount: -0.5 },
    ]);
  });

  it('reconstructs first-sync daily balances backward from currentBalance', () => {
    const series = buildBalanceSeries({
      currentBalance: 10000,
      flows: [
        { date: '2026-05-02', amount: 2000 },
        { date: '2026-05-04', amount: -500 },
      ],
      baseline: null,
      fromDate: '2026-05-01',
      today: '2026-05-05',
    });
    expect(series).toEqual([
      { date: '2026-05-01', amount: 8500 },
      { date: '2026-05-02', amount: 10500 },
      { date: '2026-05-03', amount: 10500 },
      { date: '2026-05-04', amount: 10000 },
      { date: '2026-05-05', amount: 10000 },
    ]);
  });

  it('reconstructs later-sync daily balances forward from previous baseline', () => {
    const series = buildBalanceSeries({
      currentBalance: 12500,
      flows: [
        { date: '2026-05-01', amount: 999 }, // on baseline day, ignored
        { date: '2026-05-03', amount: 1000 },
      ],
      baseline: { date: '2026-05-01', amount: 10000 },
      fromDate: '2026-05-01',
      today: '2026-05-05',
    });
    expect(series).toEqual([
      { date: '2026-05-02', amount: 10000 },
      { date: '2026-05-03', amount: 11000 },
      { date: '2026-05-04', amount: 11000 },
      { date: '2026-05-05', amount: 12500 },
    ]);
  });

  it('returns only today when start >= today or fetch window misses baseline gap', () => {
    expect(
      buildBalanceSeries({
        currentBalance: 5000,
        flows: [],
        baseline: { date: '2026-05-05', amount: 4900 },
        fromDate: '2026-05-01',
        today: '2026-05-05',
      }),
    ).toEqual([{ date: '2026-05-05', amount: 5000 }]);

    expect(
      buildBalanceSeries({
        currentBalance: 5000,
        flows: [],
        baseline: { date: '2026-05-01', amount: 4900 },
        fromDate: '2026-05-03',
        today: '2026-05-05',
      }),
    ).toEqual([{ date: '2026-05-05', amount: 5000 }]);
  });

  it('includes interest, dividends, and fees in cashFlowsFromRows', () => {
    const flows = cashFlowsFromRows([
      { kind: 'interest', date: '2026-05-01', amount: 2.5, fee: 0 },
      { kind: 'dividend', date: '2026-05-02', amount: 40, fee: 0 },
      { kind: 'fee', date: '2026-05-03', amount: -0.7, fee: 0 },
    ]);
    expect(flows).toEqual([
      { date: '2026-05-01', amount: 2.5 },
      { date: '2026-05-02', amount: 40 },
      { date: '2026-05-03', amount: -0.7 },
    ]);
  });

  it('emits only real month-end checkpoints plus today without interpolating intermediate days', () => {
    const series = buildBalanceSeries({
      currentBalance: 1300,
      flows: [
        { date: '2026-04-30', amount: 100 },
        { date: '2026-05-02', amount: 100 },
      ],
      baseline: null,
      checkpoints: [
        { date: '2026-05-31', amount: 1200 },
        { date: '2026-04-30', amount: 1000 },
        { date: '2026-03-31', amount: 900 }, // before fromDate -> excluded
      ],
      fromDate: '2026-04-15',
      today: '2026-06-10',
    });
    expect(series).toEqual([
      { date: '2026-04-30', amount: 1000 },
      { date: '2026-05-31', amount: 1200 },
      { date: '2026-06-10', amount: 1300 },
    ]);
  });

  it('emits only checkpoints strictly after previous baseline plus today', () => {
    const series = buildBalanceSeries({
      currentBalance: 1200,
      flows: [],
      baseline: { date: '2026-04-28', amount: 1000 },
      checkpoints: [
        { date: '2026-03-31', amount: 950 },
        { date: '2026-04-30', amount: 1100 },
      ],
      fromDate: '2026-04-28',
      today: '2026-05-02',
    });
    expect(series).toEqual([
      { date: '2026-04-30', amount: 1100 },
      { date: '2026-05-02', amount: 1200 },
    ]);
  });
});
