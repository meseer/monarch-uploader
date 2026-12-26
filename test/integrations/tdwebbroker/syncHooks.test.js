import syncHooks from '../../../src/integrations/tdwebbroker/sinks/monarch/syncHooks';
import { holdingsHooks, fetchTdPositions } from '../../../src/integrations/tdwebbroker/sinks/monarch/holdings';
import { CAD_NO, USD_NO, activity } from './helpers';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn(), getTodayLocal: vi.fn(() => '2026-03-10') }));
vi.mock('../../../src/services/common/accountService', () => ({ default: { getHoldingMapping: vi.fn() } }));
vi.mock('../../../src/ui/components/securitySelector', () => ({ showMonarchSecuritySelector: vi.fn() }));
vi.mock('../../../src/api/monarch', () => ({ default: {} }));

const account = (currency = 'CAD') => ({
  accountId: currency === 'CAD' ? CAD_NO : USD_NO,
  apiId: `api-${currency}`,
  groupNumber: '12AB34',
  currency,
  typeCode: 'SDRSP',
  status: 'OPEN',
  nickname: 'Retirement',
  displayName: `Retirement (${currency})`,
});

const openOrder = {
  id: 'ord-1',
  accountNumber: CAD_NO,
  orderSubmissionDate: '2026-03-10T09:45:00-0500',
  quantity: 10,
  security: { symbol: 'AAA' },
  extendedTerms: { orderAction: 'BUY' },
  orderEstimate: { total: 100 },
  orderStatus: 'OPEN',
};

function makeApi(overrides = {}) {
  return {
    getAccount: vi.fn(async () => account()),
    searchActivity: vi.fn(async (id, range) =>
      range
        ? [activity({ tradeDate: '2026-03-01T00:00:00-0500' }), activity({ tradeDate: '2026-01-02T00:00:00-0500' })]
        : [activity({ tradeDate: '2026-03-10T00:00:00-0400', netAmount: 7 })],
    ),
    getOpenOrders: vi.fn(async () => [openOrder]),
    getBalanceTrend: vi.fn(async () => ({
      currency: 'CAD',
      startDate: null,
      points: [{ date: '2026-02-28', marketValue: 50 }],
    })),
    getFxRate: vi.fn(async () => 1),
    ...overrides,
  };
}

const onProgress = vi.fn();

describe('fetchTransactions', () => {
  it('merges dated and recent activity, keeps the window and adds open orders', async () => {
    const api = makeApi();
    const result = await syncHooks.fetchTransactions(api, CAD_NO, '2026-02-01', { onProgress });

    expect(api.searchActivity).toHaveBeenCalledWith(CAD_NO, { startDate: '2026-02-01', endDate: '2026-03-10' });
    expect(api.searchActivity).toHaveBeenCalledWith(CAD_NO);
    expect(result.settled.map((row) => row.date)).toEqual(['2026-03-01', '2026-03-10']);
    expect(result.pending).toHaveLength(1);
    expect(result.pending[0]).toMatchObject({ source: 'order', side: 'BUY', amount: -100 });
    expect(result.sourceDataComplete).toBe(true);
    expect(result.invalid).toEqual([]);
    expect(result.metadata).toEqual({ trendPoints: [{ date: '2026-02-28', marketValue: 50 }], trendRate: 1 });
  });

  it('loads activity, orders and the balance trend at the same time', async () => {
    const started = [];
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const wait = (name, value) =>
      vi.fn(async () => {
        started.push(name);
        if (started.length === 4) release();
        await gate;
        return value;
      });
    const api = makeApi({
      searchActivity: wait('activity', []),
      getOpenOrders: wait('orders', []),
      getBalanceTrend: wait('trend', { currency: 'CAD', startDate: null, points: [] }),
    });
    await syncHooks.fetchTransactions(api, CAD_NO, '2026-02-01', { onProgress });
    expect(started.sort()).toEqual(['activity', 'activity', 'orders', 'trend']);
  });

  it('starts at the two-year limit for older windows and reports skipped rows', async () => {
    const api = makeApi({ searchActivity: vi.fn(async () => [activity({ action: 'ODD' })]) });
    const result = await syncHooks.fetchTransactions(api, CAD_NO, '2020-01-01', { onProgress });
    expect(api.searchActivity).toHaveBeenCalledWith(CAD_NO, { startDate: '2024-03-11', endDate: '2026-03-10' });
    expect(result.invalid).toHaveLength(1);
  });

  it('only runs the recent search for a window starting after today', async () => {
    const api = makeApi();
    await syncHooks.fetchTransactions(api, CAD_NO, '2026-03-11', { onProgress });
    expect(api.searchActivity).toHaveBeenCalledTimes(1);
    expect(api.searchActivity).toHaveBeenCalledWith(CAD_NO);
  });

  it('marks the feed incomplete when open orders cannot be read', async () => {
    const api = makeApi({
      getOpenOrders: vi.fn(async () => {
        throw new Error('down');
      }),
    });
    const result = await syncHooks.fetchTransactions(api, CAD_NO, '2026-02-01', { onProgress });
    expect(result.pending).toEqual([]);
    expect(result.sourceDataComplete).toBe(false);
  });

  it('enriches settled trades from historical orders when open orders do not contain them', async () => {
    const buyActivity = activity({
      tradeDate: '2026-03-01T00:00:00-0500',
      action: 'BUY',
      securityNumber: '28749F',
      quantity: 50,
      netAmount: -700,
    });
    const api = makeApi({
      searchActivity: vi.fn(async (id, range) => (range ? [buyActivity] : [])),
      getOpenOrders: vi.fn(async () => []),
      getHistoricalOrders: vi.fn(async () => [
        {
          id: 'hist-1',
          accountNumber: CAD_NO,
          orderSubmissionDate: '2026-03-01T09:30:00-0500',
          quantity: 50,
          security: { symbol: 'DLR' },
          extendedTerms: { orderAction: 'BUY', orderType: 'LIMIT', limitPrice: 14 },
          orderStatus: 'FILLED',
        },
      ]),
    });
    const result = await syncHooks.fetchTransactions(api, CAD_NO, '2026-02-01', { onProgress });
    expect(api.getHistoricalOrders).toHaveBeenCalledWith(CAD_NO);
    expect(result.settled[0]).toMatchObject({
      symbol: 'DLR',
      orderInfo: { orderType: 'LIMIT', limitPrice: 14, status: 'FILLED' },
    });

    // Historical orders failure is non-fatal
    api.getHistoricalOrders.mockRejectedValueOnce(new Error('hist down'));
    const fallback = await syncHooks.fetchTransactions(api, CAD_NO, '2026-02-01', { onProgress });
    expect(fallback.settled[0].symbol).toBeUndefined();
  });

  it('enriches security transfers with position symbols and sibling currency journals', async () => {
    const cadPair = [
      activity({
        tradeDate: '2026-03-10T00:00:00-0400',
        action: 'TFROUT',
        description: 'SAMPLE ETF',
        securityNumber: '',
        quantity: 0,
        netAmount: -1500,
      }),
      activity({
        tradeDate: '2026-03-10T00:00:00-0400',
        action: 'TFROUT',
        description: 'SAMPLE ETF',
        securityNumber: '12345A',
        quantity: -100,
        netAmount: 1500,
      }),
    ];
    const usdPair = [
      activity({
        tradeDate: '2026-03-10T00:00:00-0400',
        action: 'TFR-IN',
        description: 'SAMPLE ETF',
        securityNumber: '',
        quantity: 0,
        netAmount: 1100,
      }),
      activity({
        tradeDate: '2026-03-10T00:00:00-0400',
        action: 'TFR-IN',
        description: 'SAMPLE ETF',
        securityNumber: '12345A',
        quantity: 100,
        netAmount: -1100,
      }),
    ];
    const api = makeApi({
      getAccountsSummary: vi.fn(async () => [account('CAD'), account('USD')]),
      getPositions: vi.fn(async () => ({
        currency: 'CAD',
        records: [{ securityId: '12345A', quantity: 100, symbol: { tickerSymbol: 'AAA' } }],
        cashBalance: 0,
      })),
      searchActivity: vi.fn(async (id, range) => {
        if (range) return [];
        return id === CAD_NO ? cadPair : usdPair;
      }),
      getOpenOrders: vi.fn(async () => []),
    });
    const result = await syncHooks.fetchTransactions(api, CAD_NO, '2026-03-01', { onProgress });
    expect(result.settled).toHaveLength(1);
    expect(result.settled[0]).toMatchObject({
      actionCode: 'TFROUT',
      symbol: 'AAA',
      quantity: -100,
      amount: -1500,
      counterpartyCurrency: 'USD',
    });

    // Positions and sibling lookup failures are non-fatal
    api.getPositions.mockRejectedValueOnce(new Error('pos down'));
    api.getAccountsSummary.mockRejectedValueOnce(new Error('accts down'));
    const fallback = await syncHooks.fetchTransactions(api, CAD_NO, '2026-03-01', { onProgress });
    expect(fallback.settled).toHaveLength(1);
    expect(fallback.settled[0].symbol).toBeUndefined();
    expect(fallback.settled[0].counterpartyCurrency).toBeUndefined();
  });

  it('keeps syncing without balance history when the trend fails', async () => {
    const api = makeApi({
      getBalanceTrend: vi.fn(async () => {
        throw new Error('nope');
      }),
    });
    const result = await syncHooks.fetchTransactions(api, CAD_NO, '2026-02-01', { onProgress });
    expect(result.metadata).toEqual({ trendPoints: [], trendRate: 1 });
  });

  it("converts the trend of a USD account with TD's rate", async () => {
    const api = makeApi({
      getAccount: vi.fn(async () => account('USD')),
      getBalanceTrend: vi.fn(async () => ({ currency: '', startDate: null, points: [] })),
      getFxRate: vi.fn(async (from) => (from === 'CAD' ? 1 : 1.25)),
    });
    expect((await syncHooks.fetchTransactions(api, USD_NO, '2026-02-01', { onProgress })).metadata.trendRate).toBe(1);
    api.getBalanceTrend.mockResolvedValue({ currency: 'USD', startDate: null, points: [] });
    expect((await syncHooks.fetchTransactions(api, USD_NO, '2026-02-01', { onProgress })).metadata.trendRate).toBe(
      1.25,
    );
  });
});

describe('processing and ids', () => {
  it('processes settled rows and pending orders, pending only when included', async () => {
    const { settled, pending } = await syncHooks.fetchTransactions(makeApi(), CAD_NO, '2026-02-01', { onProgress });
    const withPending = syncHooks.processTransactions(
      settled,
      pending.map((p) => ({ ...p, generatedId: 'tdwebbroker-tx:1' })),
      { includePending: true },
    );
    expect(withPending.settled[0]).toMatchObject({ isPending: false, autoCategory: 'Transfer' });
    expect(withPending.pending[0]).toMatchObject({ isPending: true, pendingId: 'tdwebbroker-tx:1' });
    expect(syncHooks.processTransactions(settled, pending, { includePending: false }).pending).toEqual([]);

    expect(syncHooks.getSettledRefId(settled[0])).toBe(settled[0].referenceNumber);
    expect(syncHooks.getSettledRefId(withPending.settled[0])).toBe(settled[0].referenceNumber);
    expect(syncHooks.getSettledRefId({})).toBe('');
    expect(syncHooks.getPendingRefId(withPending.pending[0])).toBe('tdwebbroker-tx:1');
    expect(syncHooks.getPendingRefId({})).toBe('');
    expect(syncHooks.getPendingIdFields(pending[0])).toEqual([CAD_NO, '2026-03-10', 'BUY', 'AAA', '10']);
    expect(syncHooks.getSettledAmount(settled[0])).toBe(100);
    expect(syncHooks.getSettledAmount({})).toBe(0);
    expect(await syncHooks.resolveCategories(settled)).toBe(settled);
  });

  it('writes order summary + id into pending notes, details on request, and updates settled notes', () => {
    expect(
      syncHooks.buildTransactionNotes(
        { isPending: true, notes: 'BUY 10 DLR (LIMIT @ 14.63, OPEN)', pendingId: 'tdwebbroker-tx:1' },
        {},
      ),
    ).toBe('BUY 10 DLR (LIMIT @ 14.63, OPEN)\ntdwebbroker-tx:1');
    expect(syncHooks.buildTransactionNotes({ isPending: true, pendingId: 'tdwebbroker-tx:1' }, {})).toBe(
      'tdwebbroker-tx:1',
    );
    expect(syncHooks.buildTransactionNotes({ isPending: true }, {})).toBe('');
    const tx = { isPending: false, notes: 'BUY 1 A', details: 'BUY' };
    expect(syncHooks.buildTransactionNotes(tx, { storeTransactionDetailsInNotes: false })).toBe('BUY 1 A');
    expect(syncHooks.buildTransactionNotes(tx, { storeTransactionDetailsInNotes: true })).toBe('BUY 1 A\nBUY');
    expect(syncHooks.buildTransactionNotes({ notes: '', details: 'X' })).toBe('');

    const settledRow = {
      kind: 'buy',
      date: '2026-03-10',
      symbol: 'DLR',
      quantity: 10,
      commission: -9.99,
      amount: -156.29,
      currency: 'CAD',
      actionCode: 'BUY',
      category: 'Buy',
      referenceNumber: 'tdwebbroker:1',
      orderInfo: { orderType: 'LIMIT', limitPrice: 14.63, status: 'FILLED' },
    };
    expect(
      syncHooks.buildSettledNotes(settledRow, 'BUY 10 DLR (LIMIT @ 14.63, PARTIALLY_FILLED)\nMy custom note'),
    ).toBe('BUY 10 DLR (LIMIT @ 14.63, FILLED), commission 9.99\nMy custom note');
  });
});

describe('balance history', () => {
  const metadata = { trendPoints: [{ date: '2026-02-28', marketValue: 50 }], trendRate: 2 };

  it('uploads converted chart points then today, with the asset sign kept', () => {
    expect(
      syncHooks.buildBalanceHistory({
        currentBalance: 120,
        metadata,
        fromDate: '2026-01-01',
        invertBalance: true,
        today: '2026-03-10',
      }),
    ).toEqual([
      { date: '2026-02-28', amount: 100 },
      { date: '2026-03-10', amount: 120 },
    ]);
  });

  it('only adds points after the previous upload, and handles missing data', () => {
    expect(
      syncHooks.buildBalanceHistory({
        currentBalance: 0,
        metadata,
        fromDate: '2026-01-01',
        invertBalance: false,
        previousBalance: { date: '2026-03-01', amount: 1 },
        today: '2026-03-10',
      }),
    ).toEqual([{ date: '2026-03-10', amount: 0 }]);
    expect(
      syncHooks.buildBalanceHistory({ currentBalance: null, metadata, fromDate: '2026-01-01', invertBalance: true }),
    ).toBeNull();
    expect(
      syncHooks.buildBalanceHistory({ currentBalance: 1, metadata: null, fromDate: '2026-01-01', invertBalance: true }),
    ).toEqual([{ date: '2026-03-10', amount: 1 }]);
  });
});

describe('start date, account entry and holdings', () => {
  it('suggests the start of the performance history, else the two-year limit', async () => {
    const withStart = makeApi({
      getBalanceTrend: vi.fn(async () => ({ startDate: '2025-05-01T00:00:00-0400', points: [] })),
    });
    expect(await syncHooks.suggestStartDate(withStart, CAD_NO)).toEqual({
      date: '2025-05-01',
      description: 'Start of the performance history',
    });

    const fromPoints = makeApi({
      getBalanceTrend: vi.fn(async () => ({
        startDate: null,
        points: [{ date: '2025-08-31' }, { date: '2025-06-30' }, {}],
      })),
    });
    expect((await syncHooks.suggestStartDate(fromPoints, CAD_NO)).date).toBe('2025-06-30');

    const failing = makeApi({
      getBalanceTrend: vi.fn(async () => {
        throw new Error('x');
      }),
    });
    expect(await syncHooks.suggestStartDate(failing, CAD_NO)).toEqual({
      date: '2024-03-11',
      description: 'Oldest activity TD shows (2 years)',
    });
    const empty = makeApi({ getBalanceTrend: vi.fn(async () => ({ startDate: null, points: [] })) });
    expect((await syncHooks.suggestStartDate(empty, CAD_NO)).date).toBe('2024-03-11');
  });

  it('stores the account without its API id', () => {
    const entry = syncHooks.buildAccountEntry(account('USD'));
    expect(entry).toEqual({
      id: USD_NO,
      accountId: USD_NO,
      groupNumber: '12AB34',
      currency: 'USD',
      typeCode: 'SDRSP',
      nickname: 'Retirement (USD)',
      displayName: 'Retirement (USD)',
    });
    expect(JSON.stringify(entry)).not.toContain('api-');
  });

  it('opts into the holdings step', () => {
    expect(syncHooks.fetchPositions).toBe(fetchTdPositions);
    expect(syncHooks.holdingsHooks).toBe(holdingsHooks);
  });
});
