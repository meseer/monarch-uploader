import { buildTrendSeries } from '../../../src/integrations/tdwebbroker/sinks/monarch/balanceHistory';
import { trendPointValue } from '../../../src/integrations/tdwebbroker/source/balanceTrend';

describe('trendPointValue', () => {
  it('reads the first value field and never the market change', () => {
    expect(trendPointValue({ date: 'd', marketValue: 10, value: 3 })).toBe(10);
    expect(trendPointValue({ date: 'd', balance: { amount: 7 } })).toBe(7);
    expect(trendPointValue({ date: 'd', marketChange: 5 })).toBeNull();
    expect(trendPointValue({ date: 'd', value: 'x', amount: Number.NaN })).toBeNull();
  });
});

describe('buildTrendSeries', () => {
  const points = [
    { date: '2025-12-31T00:00:00-0500', marketValue: 90 },
    { date: '2026-01-31T00:00:00-0500', marketValue: 100 },
    { date: '2026-02-28T00:00:00-0500', marketValue: 110 },
    { date: '2026-02-28T00:00:00-0500', marketChange: 4 },
    { date: 'bad', marketValue: 1 },
    { date: '2026-03-10T00:00:00-0400', marketValue: 999 },
  ];

  it('keeps points of the window, converts them and ends with today', () => {
    expect(
      buildTrendSeries({ points, rate: 1.5, currentBalance: 200, fromDate: '2026-01-01', today: '2026-03-10' }),
    ).toEqual([
      { date: '2026-01-31', amount: 150 },
      { date: '2026-02-28', amount: 165 },
      { date: '2026-03-10', amount: 200 },
    ]);
  });

  it('keeps only points after the previous upload', () => {
    expect(
      buildTrendSeries({
        points,
        rate: 1,
        currentBalance: 1,
        fromDate: '2025-01-01',
        after: '2026-01-31',
        today: '2026-03-10',
      }).map((p) => p.date),
    ).toEqual(['2026-02-28', '2026-03-10']);
  });

  it('is just today without points', () => {
    expect(
      buildTrendSeries({ points: [], rate: 1, currentBalance: 5, fromDate: '2026-01-01', today: '2026-01-02' }),
    ).toEqual([{ date: '2026-01-02', amount: 5 }]);
  });
});
