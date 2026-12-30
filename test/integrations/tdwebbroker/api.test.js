import { withReadCache } from '../../../src/core/readCache';
import { createApi, pickFxRate } from '../../../src/integrations/tdwebbroker/source/api';
import { CAD_NO, USD_NO, fxBody, json, rawAccounts, routedClient, activity } from './helpers';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn() }));

const details = (total, cash = total, currency = 'CAD') =>
  json({
    currency,
    additionalDetails: {
      HOLDINGS_BALANCES: {
        realTimeTotalMarketValue: total,
        realTimeCashBalance: cash,
        realTimeSecurityMarketValue: total - cash,
        realTimeAsOfDate: '2026-01-15T10:00:00-0500',
      },
    },
  });

const standard = (extra = {}) => ({
  '/v2/accountsV2?': json(rawAccounts()),
  '/v1/fx/rates': json(fxBody),
  ...extra,
});

describe('tdwebbroker API — accounts and session', () => {
  it('lists accounts and adds AJAXREQUEST to every call', async () => {
    const client = routedClient(standard());
    const accounts = await createApi(client).getAccountsSummary();
    expect(accounts.map((a) => a.accountId)).toEqual([CAD_NO, USD_NO]);
    expect(client.request.mock.calls[0][0]).toMatchObject({
      method: 'GET',
      url: 'https://webbroker.td.com/waw/brk/wb/services/rest/v2/accountsV2?AJAXREQUEST=1',
      headers: { Accept: 'application/json' },
    });
  });

  it('checkConnection fails with a sign-in message when signed out', async () => {
    for (const response of [json({}, 401), json({}, 403), json('<html>sign in</html>')]) {
      const api = createApi(routedClient({ '/v2/accountsV2?': response }));
      await expect(api.checkConnection()).rejects.toThrow(/Not signed in to TD WebBroker/);
    }
    await expect(createApi(routedClient(standard())).checkConnection()).resolves.toBeUndefined();
  });

  it('maps other HTTP failures to readable errors', async () => {
    const cases = [
      [403, /refused access \(balances\)/],
      [404, /not found \(balances\)/],
      [500, /having problems \(balances, HTTP 500\)/],
      [302, /HTTP 302 \(balances\)/],
    ];
    for (const [status, message] of cases) {
      const api = createApi(routedClient(standard({ '/details': json({}, status) })));
      await expect(api.getBalanceSnapshot(CAD_NO)).rejects.toThrow(message);
    }
  });

  it('rejects an unknown account after refreshing the list', async () => {
    const client = routedClient(standard());
    await expect(createApi(client).getAccount('NOPE')).rejects.toThrow(/NOPE was not found/);
  });
});

describe('tdwebbroker API — balances and FX', () => {
  it('reads live balances by the opaque id', async () => {
    const client = routedClient(standard({ '/api-id-cad/details': details(500, 200) }));
    const snapshot = await createApi(client).getBalanceSnapshot(CAD_NO);
    expect(snapshot).toEqual({
      currency: 'CAD',
      totalMarketValue: 500,
      cashBalance: 200,
      securityMarketValue: 300,
      asOf: '2026-01-15T10:00:00-0500',
    });
  });

  it('fails without a live total and defaults missing parts', async () => {
    const empty = routedClient(standard({ '/details': json({}) }));
    await expect(createApi(empty).getBalanceSnapshot(CAD_NO)).rejects.toThrow(/did not return a current balance/);
    const partial = routedClient(
      standard({
        '/details': json({ additionalDetails: { HOLDINGS_BALANCES: { realTimeTotalMarketValue: 10 } } }),
      }),
    );
    expect(await createApi(partial).getBalanceSnapshot(USD_NO)).toMatchObject({
      currency: 'USD',
      cashBalance: null,
      securityMarketValue: 0,
      asOf: null,
    });
  });

  it("converts a USD balance to CAD at TD's rate and leaves CAD alone", async () => {
    const client = routedClient(
      standard({
        '/api-id-usd/details': details(100, 100, 'USD'),
        '/api-id-cad/details': details(50),
      }),
    );
    const api = createApi(client);
    expect(await api.getBalance(USD_NO)).toEqual({
      currentBalance: 125,
      currency: 'CAD',
      nativeBalance: 100,
      nativeCurrency: 'USD',
      fxRate: 1.25,
    });
    expect((await api.getBalance(CAD_NO)).currentBalance).toBe(50);
    expect(client.request.mock.calls.filter(([r]) => r.url.includes('/fx/'))).toHaveLength(1);
  });

  it('fails when TD has no rate for the pair', async () => {
    const api = createApi(routedClient(standard({ '/v1/fx/rates': json({ SRC: [] }) })));
    await expect(api.getFxRate('USD', 'CAD')).rejects.toThrow(/did not return a USD to CAD exchange rate/);
  });

  it('picks a rate from any source group, by pair or flat fields', () => {
    expect(pickFxRate(fxBody, 'CAD', 'USD')).toBe(0.8);
    expect(pickFxRate({ X: 'no', Y: [{ from: 'USD', to: 'CAD', rate: 1.3 }] }, 'USD', 'CAD')).toBe(1.3);
    expect(pickFxRate({ Y: [{ from: 'USD', to: 'CAD', rate: 0 }, null] }, 'USD', 'CAD')).toBeNull();
    expect(pickFxRate(null, 'USD', 'CAD')).toBeNull();
  });
});

describe('tdwebbroker API — activity', () => {
  it('pages with the restart token and sends dated filters in Eastern time', async () => {
    const bodies = [];
    const pages = [
      json({ records: [activity()], pagination: { restartToken: 'next' } }),
      json({ records: [activity({ netAmount: 5 })], pagination: { restartToken: '' } }),
    ];
    const client = routedClient(
      standard({
        '/activity/search-requests': (request) => {
          bodies.push(JSON.parse(request.data));
          return pages.shift();
        },
      }),
    );
    const records = await createApi(client).searchActivity(CAD_NO, { startDate: '2026-01-01', endDate: '2026-07-10' });

    expect(records).toHaveLength(2);
    expect(bodies[0]).toEqual({
      accountId: 'api-id-cad',
      restartToken: '',
      startDate: '2026-01-01T00:00:00-0500',
      endDate: '2026-07-10T23:59:59-0400',
      dateType: 'TRADE_DATE',
      sortBy: 'TRADE_DATE',
      sortDirection: 'DESC',
    });
    expect(bodies[1].restartToken).toBe('next');
    expect(client.request.mock.calls.at(-1)[0].headers['Content-Type']).toBe('application/json');
  });

  it('sends no dates for the recent search and tolerates a body without records', async () => {
    const bodies = [];
    const client = routedClient(
      standard({
        '/activity/search-requests': (request) => {
          bodies.push(JSON.parse(request.data));
          return json({});
        },
      }),
    );
    expect(await createApi(client).searchActivity(USD_NO)).toEqual([]);
    expect(bodies[0]).toEqual({ accountId: 'api-id-usd', restartToken: '' });
  });

  it('stops a restart token that never runs out', async () => {
    const client = routedClient(
      standard({
        '/activity/search-requests': json({ records: [], pagination: { restartToken: 'again' } }),
      }),
    );
    await expect(createApi(client).searchActivity(CAD_NO)).rejects.toThrow(/history is incomplete/);
  });
});

describe('tdwebbroker API — orders, positions, trend', () => {
  it('returns the open orders of one account with their submission date', async () => {
    const client = routedClient(
      standard({
        '/v3/orders': json({
          orderTerms: [
            {
              accountInfo: { accountId: 'api-id-cad' },
              orderSubmissionDate: '2026-01-15T09:30:00-0500',
              order: [{ id: 'o1' }],
            },
            { accountInfo: { accountNumber: CAD_NO }, order: [{ id: 'o2' }] },
            { accountInfo: { accountId: 'api-id-usd' }, order: [{ id: 'o3' }] },
            { accountInfo: { accountId: 'api-id-cad' } },
          ],
        }),
      }),
    );
    const orders = await createApi(client).getOpenOrders(CAD_NO);
    expect(orders.map((o) => o.id)).toEqual(['o1', 'o2']);
    expect(orders[0]).toMatchObject({ accountNumber: CAD_NO, orderSubmissionDate: '2026-01-15T09:30:00-0500' });
  });

  it('asks once per sync for what covers every account, and for the positions of an account', async () => {
    const terms = [
      { accountInfo: { accountId: 'api-id-cad' }, order: [{ id: 'cad' }] },
      { accountInfo: { accountId: 'api-id-usd' }, order: [{ id: 'usd' }] },
    ];
    const client = routedClient(
      standard({
        '/v3/orders': json({ orderTerms: terms }),
        '/positions': json({ records: [] }),
      }),
    );
    const api = createApi(client);
    await withReadCache(async () => {
      for (const [accountId, id] of [
        [CAD_NO, 'cad'],
        [USD_NO, 'usd'],
      ]) {
        await api.getAccountsSummary();
        expect((await api.getOpenOrders(accountId)).map((o) => o.id)).toEqual([id]);
        expect((await api.getHistoricalOrders(accountId)).map((o) => o.id)).toEqual([id]);
        expect(await api.getFxRate('USD', 'CAD')).toBe(1.25);
        await api.getPositions(accountId);
        await api.getPositions(accountId);
      }
    });
    const paths = client.request.mock.calls.map(([{ url }]) => new URL(url).pathname.split('/rest')[1]);
    expect(paths.sort()).toEqual([
      '/v1/fx/rates',
      '/v2/accountsV2',
      '/v2/accountsV2/api-id-cad/positions',
      '/v2/accountsV2/api-id-usd/positions',
      '/v3/orders',
      '/v3/orders/historical',
    ]);
  });

  it('tolerates an order list without terms and reads historical orders', async () => {
    expect(await createApi(routedClient(standard({ '/v3/orders': json({}) }))).getOpenOrders(CAD_NO)).toEqual([]);
    const histClient = routedClient(
      standard({
        '/v3/orders/historical': json({
          orderTerms: [
            {
              accountInfo: { accountNumber: CAD_NO },
              orderSubmissionDate: '2026-01-14T10:00:00-0500',
              order: [{ id: 'h1' }],
            },
          ],
        }),
      }),
    );
    expect((await createApi(histClient).getHistoricalOrders(CAD_NO)).map((o) => o.id)).toEqual(['h1']);
  });

  it('reads positions with the live cash, falling back to the plain cash balance', async () => {
    const live = routedClient(
      standard({
        '/api-id-cad/positions': json({
          records: [{ symbol: 'AAA' }],
          accountDetails: { cashBalance: 1, additionalDetails: { HOLDINGS_BALANCES: { realTimeCashBalance: 7 } } },
        }),
      }),
    );
    expect(await createApi(live).getPositions(CAD_NO)).toEqual({
      currency: 'CAD',
      records: [{ symbol: 'AAA' }],
      isListed: true,
      cashBalance: 7,
    });

    const plain = routedClient(standard({ '/positions': json({ accountDetails: { cashBalance: 3 } }) }));
    expect(await createApi(plain).getPositions(CAD_NO)).toEqual({
      currency: 'CAD',
      records: [],
      isListed: false,
      cashBalance: 3,
    });

    const none = routedClient(standard({ '/positions': json({}) }));
    expect((await createApi(none).getPositions(USD_NO)).cashBalance).toBeNull();
  });

  it('reads the balance trend since inception', async () => {
    const client = routedClient(
      standard({
        '/performance/chart-data': json({
          currency: 'USD',
          startDate: '2025-01-01T00:00:00-0500',
          balanceTrendChart: { DOLLAR_PORTFOLIO: [{ date: 'd' }] },
        }),
      }),
    );
    expect(await createApi(client).getBalanceTrend(USD_NO)).toEqual({
      currency: 'USD',
      startDate: '2025-01-01T00:00:00-0500',
      points: [{ date: 'd' }],
    });
    expect(client.request.mock.calls.at(-1)[0].url).toContain('accountId=api-id-usd&period=SINCE_INCEPTION');

    const empty = routedClient(standard({ '/performance/chart-data': json({}) }));
    expect(await createApi(empty).getBalanceTrend(CAD_NO)).toEqual({ currency: 'CAD', startDate: null, points: [] });
  });

  it('reuses balance snapshots, balance trends and activity within a sync', async () => {
    const client = routedClient(
      standard({
        '/details?filter=HOLDINGS_BALANCES': details(500, 100),
        '/performance/chart-data': json({
          currency: 'CAD',
          startDate: '2025-01-01T00:00:00-0500',
          balanceTrendChart: { DOLLAR_PORTFOLIO: [{ date: '2026-01-10' }] },
        }),
        '/activity/search-requests': json({
          records: [
            activity({ tradeDate: '2026-01-05T00:00:00-0500', description: 'OLD' }),
            activity({ tradeDate: '2026-01-20T00:00:00-0500', description: 'NEW' }),
          ],
        }),
      }),
    );
    const api = createApi(client);

    await withReadCache(async () => {
      await api.getBalanceSnapshot(CAD_NO);
      await api.getBalanceSnapshot(CAD_NO);
      await api.getBalanceTrend(CAD_NO);
      await api.getBalanceTrend(CAD_NO);
      await api.searchActivity(CAD_NO);
      await api.searchActivity(CAD_NO);
      expect(await api.searchActivity(CAD_NO, { startDate: '2026-01-01', endDate: '2026-01-31' })).toHaveLength(2);
      expect(
        (await api.searchActivity(CAD_NO, { startDate: '2026-01-10', endDate: '2026-01-31' })).map(
          (r) => r.description,
        ),
      ).toEqual(['NEW']);
    });

    const urls = client.request.mock.calls.map(([req]) => req.url);
    expect(urls.filter((u) => u.includes('/details'))).toHaveLength(1);
    expect(urls.filter((u) => u.includes('/chart-data'))).toHaveLength(1);
    expect(urls.filter((u) => u.includes('/activity/search-requests'))).toHaveLength(2);
  });
});
