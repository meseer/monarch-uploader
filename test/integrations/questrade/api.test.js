import { createApi } from '../../../src/integrations/questrade/source/api';
import { readCash, readTotal } from '../../../src/integrations/questrade/source/balances';
import { QuestradeAuthError } from '../../../src/integrations/questrade/source/errors';
import { SourceNoDataError } from '../../../src/core/sourceErrors';
import { createMockHttpClient } from '../../../src/core/httpClient';
import { ALL_SCOPES, activity, addSession } from './helpers';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn() }));

const ok = (body) => ({ status: 200, responseText: JSON.stringify(body) });

/** Client whose responses come from `respond(path)` */
function setup(respond) {
  const http = createMockHttpClient({ handler: ({ url }) => respond(url.replace('https://api.questrade.com', '')) });
  return { api: createApi(http), http };
}

describe('Questrade API', () => {
  beforeEach(() => addSession('all', { scope: ALL_SCOPES }));
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lists accounts with their UUID and display name', async () => {
    const { api, http } = setup(() =>
      ok([{ key: 'a', nickname: 'Mine', name: 'Margin' }, { key: 'b', name: 'TFSA' }, { key: 'c' }]),
    );
    const accounts = await api.getAccountsSummary();
    expect(accounts.map((account) => [account.accountId, account.displayName])).toEqual([
      ['a', 'Mine'],
      ['b', 'TFSA'],
      ['c', 'c'],
    ]);
    expect(http.requests[0].headers).toEqual({ Authorization: 'Bearer token-all' });
  });

  it('rejects an unexpected account body instead of reading it as no accounts', async () => {
    await expect(setup(() => ok({})).api.getAccounts()).rejects.toThrow('no account list');
  });

  it('checks the connection from the page session, without a request', async () => {
    const { api, http } = setup(() => ok([]));
    await expect(api.checkConnection()).resolves.toBeUndefined();
    expect(http.requests).toEqual([]);

    vi.useFakeTimers();
    sessionStorage.clear();
    const signedOut = expect(api.checkConnection()).rejects.toThrow(QuestradeAuthError);
    const request = expect(api.getAccounts()).rejects.toThrow('make sure you are logged in');
    await vi.advanceTimersByTimeAsync(7000);
    await signedOut;
    await request;
  });

  it.each([
    [401, QuestradeAuthError, 'refresh the page'],
    [500, Error, 'status 500 from /v2/brokerage-accounts'],
  ])('turns status %i into an error', async (status, type, message) => {
    const { api } = setup(() => ({ status, responseText: '' }));
    await expect(api.getAccounts()).rejects.toThrow(type);
    await expect(api.getAccounts()).rejects.toThrow(message);
  });

  it.each([404, 410])('tells an unknown account (%i) from a failed request', async (status) => {
    await expect(setup(() => ({ status, responseText: '' })).api.getBalances('a')).rejects.toThrow(SourceNoDataError);
    await expect(setup(() => ({ status: 500, responseText: '' })).api.getBalances('a')).rejects.not.toThrow(
      SourceNoDataError,
    );
  });

  it('reads the combined CAD balance, zero included', () => {
    const balances = (amount) => ({
      totalEquity: {
        combined: [
          { currencyCode: 'USD', amount: 1 },
          { currencyCode: 'CAD', amount },
        ],
      },
    });
    expect(readTotal(balances(100))).toBe(100);
    expect(readTotal(balances(0))).toBe(0);
    expect(() => readTotal(balances(null))).toThrow('no CAD balance');
    expect(() => readTotal({})).toThrow('no CAD balance');
  });

  it('reads the cash of each currency, and only when it is clear which list that is', () => {
    const list = [{ currencyCode: 'CAD', amount: 25 }];
    expect(readCash({ cash: { combined: [], perCurrency: list } })).toBe(list);
    expect(() => readCash({ cash: { a: list, b: list } })).toThrow(SourceNoDataError);
    expect(() => readCash(null)).toThrow(SourceNoDataError);
  });

  it('requests history, orders, positions and details with the expected paths', async () => {
    const { api, http } = setup(() => ok({ data: [{ n: 1 }] }));
    await expect(api.getEquityHistory('a', '2026-01-01', '2026-02-01')).resolves.toEqual([{ n: 1 }]);
    await api.getOrders('a', '2026-01-01');
    await api.getPositions('a');
    await api.getActivityDetails('/v3/tx/1');
    expect(http.requests.map((request) => request.url.replace('https://api.questrade.com', ''))).toEqual([
      '/v2/brokerage-accounts-balances/a/historical-balance?granularity=1d&to=2026-02-01&from=2026-01-01',
      '/v1/orders?from-date=2026-01-01T00:00:00.000Z&status-group=All&limit=1000&sort-by=-createdDateTime&account-uuid=a',
      '/v1/positions?sort-by=%2BmarketValue&account-uuid=a',
      '/v3/tx/1',
    ]);
  });

  it('fails on a body without a list', async () => {
    const { api } = setup(() => ok({}));
    await expect(api.getOrders('a', '2026-01-01')).rejects.toThrow('no order list');
    await expect(api.getActivity('a', '2026-01-01')).rejects.toThrow('no transaction list');
  });

  describe('getActivity', () => {
    const page = (dates, nextLink) =>
      ok({
        data: dates.map((date) => activity({ transactionUuid: `tx-${date}`, transactionDate: date })),
        metadata: { nextLink },
      });
    const dates = (rows) => rows.map((row) => row.transactionDate);

    it('reads pages until one reaches past the start date', async () => {
      const { api, http } = setup((path) => {
        if (path === '/p2') return page(['2026-03-02', '2026-02-01'], '/p3');
        return page(['2026-03-05', '2026-03-04'], '/p2');
      });
      expect(dates(await api.getActivity('a', '2026-03-02'))).toEqual(['2026-03-05', '2026-03-04', '2026-03-02']);
      expect(http.requests).toHaveLength(2);
    });

    it('reads to the end when a page is not newest first', async () => {
      const { api, http } = setup((path) =>
        path === '/p2' ? page(['2026-03-06']) : page(['2026-02-01', '2026-03-05'], '/p2'),
      );
      expect(dates(await api.getActivity('a', '2026-03-01'))).toEqual(['2026-03-05', '2026-03-06']);
      expect(http.requests).toHaveLength(2);
    });

    it('leaves out rows without a date', async () => {
      const { api } = setup(() => page([undefined, '2026-03-05']));
      expect(dates(await api.getActivity('a', '2026-03-01'))).toEqual(['2026-03-05']);
    });
  });
});
