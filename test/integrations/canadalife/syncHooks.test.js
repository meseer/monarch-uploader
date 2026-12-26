import syncHooks from '../../../src/integrations/canadalife/sinks/monarch/syncHooks';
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
const buildApi = (overrides = {}) => ({
  getAccounts: vi.fn().mockResolvedValue([PLAN]),
  loadActivityReport: vi.fn().mockResolvedValue({ activities: [PENDING_ACTIVITY, ACTIVITY, OTHER] }),
  loadBalanceHistory: vi.fn().mockResolvedValue([{ date: '2026-09-09', amount: 1 }]),
  ...overrides,
});

beforeEach(() => vi.setSystemTime(new Date('2026-09-09T12:00:00')));
afterEach(() => vi.useRealTimers());

describe('fetchTransactions', () => {
  it('separates contributions that are not invested yet', async () => {
    const api = buildApi();
    const result = await syncHooks.fetchTransactions(api, 'plan', '2026-08-01', callbacks());
    expect(result).toMatchObject({ settled: [ACTIVITY, OTHER], pending: [PENDING_ACTIVITY], invalid: [] });
    expect(api.loadActivityReport.mock.calls[0].slice(0, 3)).toEqual(['plan', '2026-08-01', '2026-09-09']);
  });

  it('never asks for days before the plan was opened', async () => {
    const api = buildApi();
    await syncHooks.fetchTransactions(api, 'plan', '2020-01-01', callbacks());
    expect(api.loadActivityReport.mock.calls.map((call) => call[1])).toEqual(['2026-06-15']);
  });
});

describe('fetchBalanceHistory', () => {
  it('loads the balances until today and shows progress', async () => {
    const api = buildApi();
    const { onProgress, signal } = callbacks();
    expect(await syncHooks.fetchBalanceHistory(api, 'plan', '2020-01-01', { onProgress, signal })).toEqual([
      { date: '2026-09-09', amount: 1 },
    ]);

    const [accountId, start, end, options] = api.loadBalanceHistory.mock.calls[0];
    expect([accountId, start, end, options.signal]).toEqual(['plan', '2026-06-15', '2026-09-09', signal]);
    options.onProgress(3, 10);
    expect(onProgress).toHaveBeenCalledWith('Loading balances (3/10)...');
  });
});

describe('transactions', () => {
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
    expect(await syncHooks.suggestStartDate(buildApi(), 'plan')).toEqual({
      date: '2026-06-15',
      description: 'Plan enrollment date',
    });
    expect(await syncHooks.suggestStartDate(buildApi(), 'unknown')).toBeNull();
    const failing = buildApi({ getAccounts: vi.fn().mockRejectedValue(new Error('down')) });
    expect(await syncHooks.suggestStartDate(failing, 'plan')).toBeNull();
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
    syncHooks.describeMissingAccounts(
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
