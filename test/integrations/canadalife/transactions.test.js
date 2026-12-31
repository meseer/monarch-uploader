import {
  mapActivityToCategory,
  processActivity,
  sanitizeInvestmentVehicleName,
} from '../../../src/integrations/canadalife/sinks/monarch/transactions';
import { CanadaLifeTokenExpiredError } from '../../../src/integrations/canadalife/source/errors';
import { PENDING_ACTIVITY, buildActivities } from './fixtures';
import {
  cutActivities,
  generateDateChunks,
  isPendingActivity,
  loadActivities,
} from '../../../src/integrations/canadalife/source/activities';

const [ACTIVITY] = buildActivities();

describe('activity categories and names', () => {
  it.each([
    ['New contribution', 'Buy'],
    ['New contribution (reversed)', 'Sell'],
    ['New contribution  - awaiting investment', 'Buy'],
    ['You switched from another subgroup/plan', 'Buy'],
    ['You switched to another subgroup/plan', 'Sell'],
    ['You switched from another investment', 'Buy'],
    ['You switched to another investment', 'Sell'],
    ['Something new', 'Uncategorized'],
    [undefined, 'Uncategorized'],
  ])('maps %s to %s', (activity, category) => {
    expect(mapActivityToCategory(activity)).toBe(category);
  });

  it('drops who contributed from the fund name', () => {
    expect(sanitizeInvestmentVehicleName('Fund A-Member')).toBe('Fund A');
    expect(sanitizeInvestmentVehicleName('Fund-B-EMPLOYER')).toBe('Fund-B');
    expect(sanitizeInvestmentVehicleName('Fund C')).toBe('Fund C');
    expect(sanitizeInvestmentVehicleName(undefined)).toBe('');
  });

  it('recognizes contributions waiting to be invested', () => {
    expect(isPendingActivity(PENDING_ACTIVITY)).toBe(true);
    expect(isPendingActivity(ACTIVITY)).toBe(false);
  });
});

describe('processActivity', () => {
  it('converts a contribution', () => {
    expect(processActivity({ ...ACTIVITY, txHashId: 'cl-tx:1' })).toEqual({
      date: '2026-08-28',
      merchant: 'International Equity Index (TDAM)',
      originalStatement: 'International Equity Index (TDAM)-Employer',
      amount: 100,
      autoCategory: 'Buy',
      notes: 'New contribution: Bought 0.500000 of International Equity Index (TDAM) @ 200.000000',
      isPending: false,
      txHashId: 'cl-tx:1',
    });
  });

  it('keeps sells negative', () => {
    const sell = processActivity({
      ...ACTIVITY,
      Activity: 'You switched to another investment',
      Amount: -100,
      Units: -0.5,
    });
    expect(sell).toMatchObject({ amount: -100, autoCategory: 'Sell' });
    expect(sell.notes).toContain('Sold 0.500000 of');
  });

  it('names unknown activity types in the notes', () => {
    const unknown = processActivity({ ...ACTIVITY, Activity: 'Something new' });
    expect(unknown.autoCategory).toBe('Uncategorized');
    expect(unknown.notes).toMatch(/\n'Something new'$/);
  });

  it('describes a pending contribution without units and price', () => {
    expect(processActivity({ ...PENDING_ACTIVITY, txHashId: 'cl-tx:2' })).toMatchObject({
      isPending: true,
      pendingId: 'cl-tx:2',
      autoCategory: 'Buy',
      notes: 'New contribution  - awaiting investment of $50 into U.S. Equity Index (TDAM)-Member',
    });
  });

  it('survives an activity with missing fields', () => {
    expect(processActivity({})).toMatchObject({ date: '', merchant: '', amount: 0, autoCategory: 'Uncategorized' });
    expect(processActivity({ Date: '2026-08-28' }).date).toBe('2026-08-28');
  });
});

describe('generateDateChunks', () => {
  it('splits a range into gapless parts of at most a year', () => {
    expect(generateDateChunks('2024-01-15', '2026-02-01')).toEqual([
      { start: '2024-01-15', end: '2025-01-15' },
      { start: '2025-01-16', end: '2026-01-16' },
      { start: '2026-01-17', end: '2026-02-01' },
    ]);
  });

  it('handles one day and an empty range', () => {
    expect(generateDateChunks('2026-01-01', '2026-01-01')).toEqual([{ start: '2026-01-01', end: '2026-01-01' }]);
    expect(generateDateChunks('2026-01-02', '2026-01-01')).toEqual([]);
  });
});

describe('loadActivities', () => {
  const load = async (loadReport, from, callbacks = {}, cutFrom = from) =>
    cutActivities(await loadActivities(loadReport, from, '2026-09-30', { onProgress: vi.fn(), ...callbacks }), cutFrom);
  const report = (activities) => ({ activities });

  it('returns activities oldest first', async () => {
    const newer = { ...ACTIVITY, Date: '2026-09-11T00:00:00' };
    const loader = vi.fn().mockResolvedValue(report([newer, ACTIVITY]));
    expect(await load(loader, '2026-08-01')).toEqual({ activities: [ACTIVITY, newer], missing: [] });
  });

  it('reports a part that failed, so the sync can load it again', async () => {
    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue(report([ACTIVITY]));
    const { activities, missing } = await load(loader, '2025-08-01');
    expect(activities).toEqual([ACTIVITY]);
    expect(missing).toEqual([{ start: '2025-08-01', end: '2026-08-01', reason: 'timeout' }]);
  });

  it('leaves out what is older than asked for, also what failed', async () => {
    const older = { ...ACTIVITY, Date: '2025-09-11T00:00:00' };
    const noDate = { ...ACTIVITY, Date: undefined };
    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(report([older, noDate, ACTIVITY]))
      .mockResolvedValue(report([]));
    const from = (cutFrom) => load(loader, '2024-08-01', {}, cutFrom);
    expect(await from('2026-08-01')).toEqual({ activities: [ACTIVITY], missing: [] });
  });

  it('starts what failed on the day that was asked for', async () => {
    const loader = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(report([]));
    expect((await load(loader, '2024-08-01', {}, '2025-03-01')).missing).toEqual([
      { start: '2025-03-01', end: '2025-08-01', reason: 'timeout' },
    ]);
  });

  it('fails when everything from the day on failed', async () => {
    const loader = vi
      .fn()
      .mockResolvedValueOnce(report([ACTIVITY]))
      .mockRejectedValue(new Error('down'));
    await expect(load(loader, '2025-08-01', {}, '2026-09-01')).rejects.toThrow('down');
  });

  it('fails when nothing could be loaded', async () => {
    await expect(load(vi.fn().mockRejectedValue(new Error('down')), '2026-08-01')).rejects.toThrow('down');
    await expect(load(vi.fn().mockRejectedValue(new Error('down')), '2024-08-01')).rejects.toThrow('down');
  });

  it('stops at once when the session expired', async () => {
    const loader = vi.fn().mockRejectedValue(new CanadaLifeTokenExpiredError('expired'));
    await expect(load(loader, '2024-08-01')).rejects.toThrow('expired');
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('reports a cancelled sync as such', async () => {
    const controller = new AbortController();
    const loader = vi.fn(async () => {
      controller.abort();
      throw new Error('aborted');
    });
    await expect(load(loader, '2024-08-01', { signal: controller.signal })).rejects.toThrow(/^Cancelled$/);
    expect(loader).toHaveBeenCalledWith('2024-08-01', '2025-08-01', controller.signal);
  });
});
