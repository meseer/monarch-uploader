import source from '../../../src/integrations/canadalife/source/accountSource';
import syncHooks from '../../../src/integrations/canadalife/sinks/monarch/syncHooks';
import { useSource } from '../../helpers/accountSource';
import { PENDING_ACTIVITY, buildActivities } from './fixtures';

const [ACTIVITY, OTHER] = buildActivities();
const PLAN = {
  accountId: 'plan',
  agreementId: 'plan',
  displayName: 'SAVINGS PLAN',
  LongNameEnglish: 'SAVINGS PLAN',
  EnglishShortName: 'RRSP',
  EnrollmentDate: '2026-06-15T00:00:00',
};
const callbacks = () => ({ onProgress: vi.fn(), signal: new AbortController().signal });
const { fetchTransactions } = useSource(source, syncHooks);
const openPlan = (api) => source.open(api, { accountId: 'plan', displayName: 'Plan', known: {} });
const buildApi = (overrides = {}) => ({
  getAccounts: vi.fn().mockResolvedValue([PLAN]),
  loadActivityReport: vi.fn().mockResolvedValue({ activities: [PENDING_ACTIVITY, ACTIVITY, OTHER] }),
  ...overrides,
});

beforeEach(() => vi.setSystemTime(new Date('2026-09-09T12:00:00')));
afterEach(() => vi.useRealTimers());

describe('fetchTransactions', () => {
  it('separates contributions that are not invested yet', async () => {
    const api = buildApi();
    const result = await fetchTransactions(api, 'plan', '2026-08-01', callbacks());
    expect(result).toMatchObject({ settled: [ACTIVITY, OTHER], pending: [PENDING_ACTIVITY], invalid: [] });
    expect(api.loadActivityReport.mock.calls[0].slice(0, 3)).toEqual(['plan', '2026-08-01', '2026-09-09']);
  });

  it('says which days could not be loaded', async () => {
    const loadActivityReport = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue({ activities: [ACTIVITY], closingBalance: 1 });
    const api = buildApi({ getAccounts: vi.fn().mockResolvedValue([]), loadActivityReport });
    expect(await fetchTransactions(api, 'plan', '2025-08-01', callbacks())).toMatchObject({
      settled: [ACTIVITY],
      invalid: [{ date: '2025-08-01', description: 'Activities from 2025-08-01 to 2026-08-01', reasons: ['timeout'] }],
    });
  });

  it('never asks for days before the plan was opened', async () => {
    const api = buildApi();
    await fetchTransactions(api, 'plan', '2020-01-01', callbacks());
    expect(api.loadActivityReport.mock.calls[0].slice(1, 3)).toEqual(['2026-06-15', '2026-09-09']);
  });
});

describe('balances', () => {
  const report = (closingBalance) => ({ activities: [], openingBalance: closingBalance - 1, closingBalance });

  it('loads the balances from when the plan was opened and shows progress', async () => {
    const api = buildApi({ loadActivityReport: vi.fn(async () => report(1)) });
    const { onProgress, signal } = callbacks();
    const data = await openPlan(api).load('2026-09-01', callbacks());
    const history = await data.balanceHistory('2020-01-01', { onProgress, signal });
    expect(history[0]).toEqual({ date: '2026-06-15', amount: 1 });
    expect(history.at(-1)).toEqual({ date: '2026-09-09', amount: 1 });
    expect(onProgress).toHaveBeenCalledWith('Loading balances (3/63)...');
    expect(api.loadActivityReport).toHaveBeenLastCalledWith('plan', '2026-09-07', '2026-09-07', signal);
  });

  it("asks for today's balance once, also for the history", async () => {
    const loadActivityReport = vi.fn(async (_id, day) => report(Number(day.slice(-2))));
    const api = buildApi({ loadActivityReport });
    const data = await openPlan(api).load('2026-09-08', callbacks());
    expect(data.balance()).toBe(9);
    expect(await data.balanceHistory('2026-09-08', callbacks())).toEqual([
      { date: '2026-09-08', amount: 8 },
      { date: '2026-09-09', amount: 9 },
    ]);
    const asked = loadActivityReport.mock.calls.map((call) => call.slice(1, 3).join(' '));
    expect(new Set(asked).size).toBe(asked.length);
  });

  it('asks again for a balance that failed, and gives the transactions all the same', async () => {
    const loadActivityReport = vi
      .fn()
      .mockResolvedValueOnce({ activities: [ACTIVITY] })
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(report(9));
    const data = await openPlan(buildApi({ loadActivityReport })).load('2026-08-01', callbacks());
    expect(data.rows('2026-08-01').settled).toEqual([ACTIVITY]);
    expect(() => data.balance()).toThrow('down');
    expect(await data.balanceHistory('2026-09-09', callbacks())).toEqual([{ date: '2026-09-09', amount: 9 }]);
  });
});

describe('transactions', () => {
  it('gives Monarch identical ones once', async () => {
    const rows = { settled: [ACTIVITY, { ...ACTIVITY }, OTHER], pending: [PENDING_ACTIVITY, PENDING_ACTIVITY] };
    expect(await syncHooks.prepareRows(rows)).toEqual({ settled: [ACTIVITY, OTHER], pending: [PENDING_ACTIVITY] });
  });

  it('leaves pending ones out when the user turned them off', () => {
    expect(syncHooks.processTransactions([], [PENDING_ACTIVITY], { includePending: false }).pending).toEqual([]);
    expect(syncHooks.processTransactions([], [PENDING_ACTIVITY], { includePending: true }).pending).toHaveLength(1);
  });

  it('adds the ID to the notes of pending ones only', () => {
    expect(syncHooks.buildTransactionNotes({ notes: 'n', isPending: true, pendingId: 'cl-tx:1' })).toBe('n\ncl-tx:1');
    expect(syncHooks.buildTransactionNotes({ notes: 'n', isPending: false, txHashId: 'cl-tx:1' })).toBe('n');
  });

  it('never asks for categories', async () => {
    const transactions = [{ autoCategory: 'Uncategorized' }];
    expect(await syncHooks.resolveCategories(transactions)).toBe(transactions);
  });

  it('returns empty references and zero amounts for missing values', () => {
    expect(syncHooks.getSettledRefId({})).toBe('');
    expect(syncHooks.getPendingRefId({})).toBe('');
    expect(syncHooks.getSettledAmount({})).toBe(0);
    expect(syncHooks.getSettledAmount(ACTIVITY)).toBe(100);
  });
});

describe('accounts', () => {
  it('suggests the enrollment date for the first sync', async () => {
    expect(await source.suggestStartDate(buildApi(), 'plan')).toEqual({
      date: '2026-06-15',
      description: 'Plan enrollment date',
    });
    expect(await source.suggestStartDate(buildApi(), 'unknown')).toBeNull();
    const failing = buildApi({ getAccounts: vi.fn().mockRejectedValue(new Error('down')) });
    expect(await source.suggestStartDate(failing, 'plan')).toBeNull();
  });

  it('stores the fields stored before the module', () => {
    expect(syncHooks.buildAccountEntry(PLAN)).toEqual({
      id: 'plan',
      agreementId: 'plan',
      nickname: 'RRSP',
      EnglishShortName: 'RRSP',
      LongNameEnglish: 'SAVINGS PLAN',
      EnrollmentDate: '2026-06-15T00:00:00',
    });
    expect(syncHooks.buildAccountEntry({ ...PLAN, EnglishShortName: '' }).nickname).toBe('SAVINGS PLAN');
  });
});

describe('describeMissingAccounts', () => {
  const describeWith = (sponsor, listed) =>
    source.describeMissingAccounts(
      {
        getSponsorInfo: async () => ({
          adminSystemId: 'x',
          sponsorName: 'EXAMPLE COMPANY',
          isMultiSponsor: false,
          hasSavingsPlans: true,
          ...sponsor,
        }),
      },
      listed,
    );

  beforeEach(() => GM_getValue.mockImplementation((_key, defaultValue) => defaultValue));

  it('starts from the day a plan that was never synced opened', async () => {
    const prompt = await describeWith({}, [PLAN]);
    expect(prompt.defaultClosedDate).toBe('2026-06-15');
    expect(prompt.closedDateHint).toContain("RRSP's opening date (2026-06-15)");
    expect(prompt.note).toBeUndefined();
    expect(prompt.description).toContain('were not returned by Canada Life');
  });

  it('starts from today when every plan was synced before', async () => {
    const { registerIntegration, clearRegistry } = await import('../../../src/core/integrationRegistry');
    const { default: manifest } = await import('../../../src/integrations/canadalife/manifest');
    registerIntegration({ manifest, api: {}, auth: {}, injectionPoint: { selectors: [], containerId: 'x' } });
    GM_getValue.mockImplementation((key, defaultValue) =>
      key === 'canadalife_accounts_list'
        ? JSON.stringify([{ canadalifeAccount: { id: 'plan' }, lastSyncDate: '2026-09-01' }])
        : defaultValue,
    );

    expect((await describeWith({}, [PLAN])).defaultClosedDate).toBe('2026-09-09');
    // At NextSteps the newest plan replaced the old ones, synced or not
    const nextSteps = await describeWith({ sponsorName: 'NEXTSTEP' }, [PLAN]);
    expect(nextSteps.defaultClosedDate).toBe('2026-06-15');
    expect(nextSteps.description).toContain('NextSteps');
    clearRegistry();
  });

  it('explains a sponsor without plans and warns about several sponsors', async () => {
    const prompt = await describeWith({ hasSavingsPlans: false, isMultiSponsor: true }, []);
    expect(prompt.description).toContain('No active savings plans were found under EXAMPLE COMPANY');
    expect(prompt.note).toContain('multiple sponsors');
    expect(prompt.defaultClosedDate).toBe('2026-09-09');
  });
});
