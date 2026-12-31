import wealthsimpleApi from '../../../src/integrations/wealthsimple/source/api';
import {
  buildBalancesFromCheckpoint,
  buildDailyBalances,
  pickCheckpoint,
} from '../../../src/integrations/wealthsimple/sinks/monarch/balance';
import { openBalanceHistory } from '../../../src/integrations/wealthsimple/source/balanceHistory';
import { getFirstSyncDate, getOpeningDate } from '../../../src/integrations/wealthsimple/source/dates';

vi.mock('../../../src/integrations/wealthsimple/source/api', () => ({ default: { fetchBalanceHistory: vi.fn() } }));

const point = (date, amount) => ({ date, amount });
const TODAY = '2026-03-10';

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-10T20:00:00Z') });
});
afterEach(() => vi.useRealTimers());

describe('first sync date', () => {
  it('is the opening date, or a year ago when unknown', () => {
    expect(getFirstSyncDate({ createdAt: '2024-05-01T10:00:00Z' })).toBe('2024-05-01');
    expect(getOpeningDate({ createdAt: 'unknown' })).toBeNull();
    expect(getFirstSyncDate({})).toBe('2025-03-10');
  });
});

describe('buildDailyBalances', () => {
  it('has every day, with same-day transactions added up and cents rounded', () => {
    expect(
      buildDailyBalances(
        [point('2026-03-03', 0.2), point('2026-03-01', 0.1), point('2026-03-03', -5)],
        '2026-03-01',
        '2026-03-03',
      ),
    ).toEqual([point('2026-03-01', 0.1), point('2026-03-02', 0.1), point('2026-03-03', -4.7)]);
  });

  it('has each day once when the clocks change', () => {
    const dates = buildDailyBalances([], '2026-03-06', '2026-03-10').map(({ date }) => date);
    expect(dates).toEqual(['2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10']);
  });
});

describe('buildBalancesFromCheckpoint', () => {
  it('does not count the transactions of the checkpoint day twice', () => {
    const transactions = [point('2026-03-07', -10), point('2026-03-09', -20), point(TODAY, -5)];
    expect(buildBalancesFromCheckpoint(transactions, point('2026-03-07', -30), TODAY, -55)).toEqual([
      point('2026-03-07', -30),
      point('2026-03-08', -30),
      point('2026-03-09', -50),
      point(TODAY, -55),
    ]);
  });

  it('is the checkpoint and today when they are a day apart', () => {
    expect(buildBalancesFromCheckpoint([point(TODAY, -5)], point('2026-03-09', -30), TODAY, -35)).toEqual([
      point('2026-03-09', -30),
      point(TODAY, -35),
    ]);
  });

  it('is only today when the checkpoint is from today', () => {
    expect(buildBalancesFromCheckpoint([], point(TODAY, -30), TODAY, -35)).toEqual([point(TODAY, -35)]);
  });
});

describe('pickCheckpoint', () => {
  const balances = [point('2026-03-02', 1), point('2026-03-03', 2), point('2026-03-04', 3)];

  it('is the balance at the start of the lookback', () => {
    expect(pickCheckpoint(balances, TODAY, 7, '2020-01-01')).toEqual(point('2026-03-03', 2));
  });
  it('is the opening day of a newer account', () => {
    expect(pickCheckpoint(balances, TODAY, 7, '2026-03-04')).toEqual(point('2026-03-04', 3));
  });
  it('is null when the history starts later', () => {
    expect(pickCheckpoint(balances, TODAY, 30, null)).toBeNull();
  });
});

describe('openBalanceHistory', () => {
  const load = (one, from, balance) => openBalanceHistory(one, from)(from, balance);
  const account = { id: 'a', type: 'SELF_DIRECTED_TFSA', currency: 'CAD', createdAt: '2020-06-01T00:00:00Z' };

  it('ends with the current balance', async () => {
    wealthsimpleApi.fetchBalanceHistory.mockResolvedValue([point('2026-03-09', 5), point(TODAY, 6)]);
    expect(await load(account, '2026-03-01', 7)).toEqual([point('2026-03-09', 5), point(TODAY, 7)]);
    expect(wealthsimpleApi.fetchBalanceHistory).toHaveBeenCalledExactlyOnceWith(['a'], 'CAD', '2026-03-01', TODAY);
  });

  it('asks for the last year on its own, and prefers its balances', async () => {
    wealthsimpleApi.fetchBalanceHistory
      .mockResolvedValueOnce([point('2021-01-01', 1), point('2025-03-10', 2)])
      .mockResolvedValueOnce([point('2025-03-10', 3)]);
    expect(await load(account, '2020-01-01', 7)).toEqual([
      point('2021-01-01', 1),
      point('2025-03-10', 3),
      point(TODAY, 7),
    ]);
    expect(wealthsimpleApi.fetchBalanceHistory.mock.calls.map((call) => call.slice(2))).toEqual([
      ['2020-06-01', '2025-03-10'],
      ['2025-03-10', TODAY],
    ]);
  });

  it('leaves out negative balances of cash accounts only', async () => {
    wealthsimpleApi.fetchBalanceHistory.mockResolvedValue([point('2026-03-08', -1), point('2026-03-09', 5)]);
    expect(await load({ ...account, type: 'CASH' }, '2026-03-01', 7)).toHaveLength(2);
    expect(await load(account, '2026-03-01', 7)).toHaveLength(3);
  });

  it('fails when there is no history', async () => {
    wealthsimpleApi.fetchBalanceHistory.mockResolvedValue([]);
    await expect(load(account, '2026-03-01', 7)).rejects.toThrow('No balance history available');
  });

  it('loads what everyone needs at once, and again only for an earlier day', async () => {
    wealthsimpleApi.fetchBalanceHistory
      .mockResolvedValueOnce([point('2026-03-02', 4), point('2026-03-08', 5)])
      .mockResolvedValueOnce([point('2026-02-01', 3), point('2026-03-02', 4), point('2026-03-08', 5)]);

    const since = openBalanceHistory(account, '2026-03-01');
    expect(await since('2026-03-01', 7)).toEqual([point('2026-03-02', 4), point('2026-03-08', 5), point(TODAY, 7)]);
    expect(await since('2026-03-05', 7)).toEqual([point('2026-03-08', 5), point(TODAY, 7)]);
    expect(await since('2026-02-01', 7)).toEqual([
      point('2026-02-01', 3),
      point('2026-03-02', 4),
      point('2026-03-08', 5),
      point(TODAY, 7),
    ]);
    expect(wealthsimpleApi.fetchBalanceHistory).toHaveBeenCalledTimes(2);
  });

  it('asks for the days of one sink when those of all fail', async () => {
    wealthsimpleApi.fetchBalanceHistory
      .mockRejectedValueOnce(new Error('too long'))
      .mockResolvedValueOnce([point('2026-03-08', 5)]);
    const since = openBalanceHistory(account, '2026-01-01');
    expect(await since('2026-03-05', 7)).toEqual([point('2026-03-08', 5), point(TODAY, 7)]);
    expect(wealthsimpleApi.fetchBalanceHistory.mock.calls.map(([, , from]) => from)).toEqual([
      '2026-01-01',
      '2026-03-05',
    ]);
  });
});
