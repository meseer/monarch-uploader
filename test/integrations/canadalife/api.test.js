/** Canada Life API: sponsor, plans, activity reports and balances. */

import { withReadCache } from '../../../src/core/readCache';
import { createApi } from '../../../src/integrations/canadalife/source/api';
import { mockFetch, readActionParams, signIn } from './harness';
import {
  ADMIN_SYSTEM_ID,
  DPSP_AGREEMENT_ID,
  RRSP_AGREEMENT_ID,
  buildActivities,
  buildActivityReportResponse,
  buildNextStepPlanSelectionResponse,
  buildNextStepSponsorInfoResponse,
  buildNoSavingsSponsorInfoResponse,
  buildPlanSelectionResponse,
  buildSponsorInfoResponse,
  mockFetchResponse,
  wrapAuraError,
  wrapAuraSuccess,
} from './fixtures';

const respond = (...bodies) => bodies.forEach((body) => global.fetch.mockResolvedValueOnce(mockFetchResponse(body)));

/** Answers activity reports from the business day requested; throws for the days in `failing`. */
function serveBalances(balances, failing = {}) {
  global.fetch.mockImplementation(async (_url, options) => {
    const { startDate } = JSON.parse(new URLSearchParams(options.body).get('message')).actions[0].params.params;
    if (failing[startDate] > 0) {
      failing[startDate] -= 1;
      throw new Error(`no report for ${startDate}`);
    }
    const [openingBalance, closingBalance] = balances[startDate];
    return mockFetchResponse(buildActivityReportResponse({ openingBalance, closingBalance, activities: null }));
  });
}
const requestedDays = () => global.fetch.mock.calls.map((_call, i) => readActionParams(i).params.startDate);

beforeEach(() => {
  mockFetch();
  signIn();
});
afterEach(() => vi.useRealTimers());

describe('accounts', () => {
  it('lists the plans of the sponsor the page is on', async () => {
    respond(buildSponsorInfoResponse(), buildPlanSelectionResponse());
    const accounts = await createApi().getAccountsSummary();

    expect(accounts.map(({ accountId, displayName }) => [accountId, displayName])).toEqual([
      [DPSP_AGREEMENT_ID, 'DEFERRED PROFIT SHARING PLAN'],
      [RRSP_AGREEMENT_ID, 'REGISTERED RETIREMENT SAVINGS PLAN'],
    ]);
    expect(readActionParams(0)).toMatchObject({ classname: 'IMSCommunityHelperSfiLwc', method: 'getSponsorInfo' });
    expect(readActionParams(1)).toMatchObject({
      classname: 'MclawGrsaActivityPlansController',
      method: 'getPlanSelectionScreenData',
      params: { adminSystemId: ADMIN_SYSTEM_ID, language: 'en' },
    });
  });

  it('reads sponsor and plans again for every list, and once for getAccounts', async () => {
    respond(
      buildSponsorInfoResponse(),
      buildPlanSelectionResponse(),
      buildNextStepSponsorInfoResponse(),
      buildNextStepPlanSelectionResponse(),
    );
    const api = createApi();
    expect(await api.getAccounts()).toHaveLength(2);
    expect(await api.getAccounts()).toHaveLength(2);
    expect(global.fetch).toHaveBeenCalledTimes(2);

    expect((await api.getAccountsSummary()).map((a) => a.EnglishShortName)).toEqual(['RRSP2']);
    expect(await api.getSponsorInfo()).toMatchObject({ sponsorName: 'NEXTSTEP', isMultiSponsor: true });
    expect(global.fetch).toHaveBeenCalledTimes(4);
  });

  it('returns no accounts for a sponsor without savings plans', async () => {
    respond(buildNoSavingsSponsorInfoResponse());
    const api = createApi();
    expect(await api.getAccountsSummary()).toEqual([]);
    expect(await api.getSponsorInfo()).toMatchObject({ hasSavingsPlans: false, isMultiSponsor: true });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('accepts the plan list of the retired controllers', async () => {
    respond(
      buildSponsorInfoResponse(),
      wrapAuraSuccess({
        IPResult: { MemberPlans: [{ agreementId: 'old', EnglishShortName: 'OLD' }] },
      }),
    );
    expect(await createApi().getAccountsSummary()).toEqual([
      { agreementId: 'old', EnglishShortName: 'OLD', accountId: 'old', displayName: 'OLD' },
    ]);
  });

  it('fails when the response has no plan list, which is not the same as no plans', async () => {
    respond(buildSponsorInfoResponse(), wrapAuraSuccess({ isSuccess: true }));
    await expect(createApi().getAccountsSummary()).rejects.toThrow('No plans found');
  });

  it('fails when the sponsor is unknown', async () => {
    respond(wrapAuraSuccess({ getSponsorInfo: {} }));
    await expect(createApi().getAccountsSummary()).rejects.toThrow('did not say whose plans');
  });
});

describe('checkConnection', () => {
  const failure = wrapAuraError({ exceptionType: 'System.Exception', message: 'not ready' });

  it('waits for a session that is not ready right after login', async () => {
    vi.useFakeTimers();
    respond(failure, buildSponsorInfoResponse());
    const check = createApi().checkConnection();
    await vi.runAllTimersAsync();
    await expect(check).resolves.toBeUndefined();
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('throws when it stays unavailable', async () => {
    vi.useFakeTimers();
    global.fetch.mockImplementation(async () => mockFetchResponse(failure));
    const check = expect(createApi().checkConnection()).rejects.toThrow('not ready');
    await vi.runAllTimersAsync();
    await check;
    expect(global.fetch).toHaveBeenCalledTimes(4);
  });
});

describe('activity reports', () => {
  const load = () => createApi().loadActivityReport('plan', '2026-08-21', '2026-09-08');

  it('returns balances and the activities untouched', async () => {
    respond(buildActivityReportResponse());
    expect(await load()).toEqual({ openingBalance: 10000, closingBalance: 10500, activities: buildActivities() });
    expect(readActionParams(0)).toMatchObject({
      method: 'getActivityReportByPlanCode',
      params: { language: 'en', agreementId: 'plan', startDate: '2026-08-21', endDate: '2026-09-08' },
    });
  });

  it('treats a missing activity list as a quiet period', async () => {
    respond(buildActivityReportResponse({ activities: null }));
    expect((await load()).activities).toEqual([]);
  });

  it('reads the retired response shape, with the first detail as the opening balance', async () => {
    respond(wrapAuraSuccess({ IPResult: { Summary: { Total: { Value: 2 }, Details: [{ Value: 1 }] } } }));
    expect(await load()).toEqual({ openingBalance: 1, closingBalance: 2, activities: [] });
  });

  it.each([
    ['no report', { isSuccess: true }, 'No activity report data'],
    ['no summary', { activityReportMap: { data: { Activities: [] } } }, 'No Summary'],
    [
      'no closing balance',
      { activityReportMap: { data: { Summary: { Details: [{ Value: 1 }] } } } },
      'closing balance',
    ],
    ['no opening balance', { activityReportMap: { data: { Summary: { Total: { Value: 1 } } } } }, 'opening balance'],
  ])('fails with %s', async (_label, body, message) => {
    respond(wrapAuraSuccess(body));
    await expect(load()).rejects.toThrow(message);
  });
});

describe('current balance', () => {
  it.each([
    ['a weekday', '2026-09-09T12:00:00', '2026-09-09'],
    ['a Sunday', '2026-09-13T12:00:00', '2026-09-11'],
  ])('uses the last business day on %s', async (_label, now, expected) => {
    vi.setSystemTime(new Date(now));
    serveBalances({ [expected]: [1, 123.45] });
    expect(await createApi().getBalance('plan')).toEqual({ currentBalance: 123.45 });
    expect(requestedDays()).toEqual([expected]);
  });
});

describe('balance history', () => {
  // 2026-09-07 is a Monday
  const WEEK = {
    '2026-09-04': [90, 100],
    '2026-09-07': [100, 101],
    '2026-09-08': [101, 102],
    '2026-09-09': [102, 103],
    '2026-09-10': [103, 104],
    '2026-09-11': [104, 105],
  };
  const load = (from, to, options) => createApi().loadBalanceHistory('plan', from, to, options);
  const amounts = (history) => history.map(({ amount }) => amount);

  it('asks for every other business day and takes the days between from the opening balances', async () => {
    serveBalances(WEEK);
    const history = await load('2026-09-07', '2026-09-11');
    expect(requestedDays()).toEqual(['2026-09-07', '2026-09-09', '2026-09-11']);
    expect(history[0]).toEqual({ date: '2026-09-07', amount: 101 });
    expect(amounts(history)).toEqual([101, 102, 103, 104, 105]);
  });

  it('asks for the last day of an even number of days separately', async () => {
    serveBalances(WEEK);
    expect(amounts(await load('2026-09-08', '2026-09-11'))).toEqual([102, 103, 104, 105]);
    expect(requestedDays()).toEqual(['2026-09-08', '2026-09-10', '2026-09-11']);
  });

  it('gives weekends the balance of the Friday before, also at the start of the range', async () => {
    serveBalances(WEEK);
    expect(await load('2026-09-06', '2026-09-07')).toEqual([
      { date: '2026-09-06', amount: 100 },
      { date: '2026-09-07', amount: 101 },
    ]);
  });

  it('covers a range of only weekend days', async () => {
    serveBalances(WEEK);
    expect(amounts(await load('2026-09-05', '2026-09-06'))).toEqual([100, 100]);
  });

  it('retries a failed day once', async () => {
    serveBalances(WEEK, { '2026-09-09': 1 });
    expect(amounts(await load('2026-09-07', '2026-09-11'))).toEqual([101, 102, 103, 104, 105]);
  });

  it('carries the day before over when a past day stays unavailable', async () => {
    serveBalances(WEEK, { '2026-09-09': 9 });
    expect(amounts(await load('2026-09-07', '2026-09-11'))).toEqual([101, 102, 102, 104, 105]);
  });

  it('fails when the newest day stays unavailable', async () => {
    serveBalances(WEEK, { '2026-09-11': 9 });
    await expect(load('2026-09-07', '2026-09-11')).rejects.toThrow('no report for 2026-09-11');
  });

  it('stops at once when the session expired', async () => {
    global.fetch.mockResolvedValue(
      mockFetchResponse({
        actions: [{ state: 'ERROR', exceptionEvent: true, error: [{ message: 'expired' }] }],
      }),
    );
    await expect(load('2026-09-07', '2026-09-11')).rejects.toThrow('Token expired');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('reports a cancelled sync as such', async () => {
    const controller = new AbortController();
    global.fetch.mockImplementation(async () => {
      controller.abort();
      throw new Error('aborted');
    });
    await expect(load('2026-09-07', '2026-09-11', { signal: controller.signal })).rejects.toThrow(/^Cancelled$/);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][1].signal).toBe(controller.signal);
  });

  it('reports progress', async () => {
    serveBalances(WEEK);
    const onProgress = vi.fn();
    await load('2026-09-07', '2026-09-11', { onProgress });
    expect(onProgress.mock.calls).toEqual([
      [1, 5],
      [3, 5],
      [5, 5],
    ]);
  });

  it('reuses activity reports and balances for the same range within a sync', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-10T12:00:00'));
    respond(buildActivityReportResponse({ openingBalance: 100, closingBalance: 105, activities: buildActivities(1) }));
    const api = createApi();

    await withReadCache(async () => {
      expect(await api.getBalance(RRSP_AGREEMENT_ID)).toEqual({ currentBalance: 105 });
      expect(await api.getBalance(RRSP_AGREEMENT_ID)).toEqual({ currentBalance: 105 });
      expect((await api.loadActivityReport(RRSP_AGREEMENT_ID, '2026-09-10', '2026-09-10')).closingBalance).toBe(105);
    });

    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});
