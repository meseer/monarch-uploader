import syncHooks from '../../../src/integrations/questrade/sinks/monarch/syncHooks';
import source from '../../../src/integrations/questrade/source/accountSource';
import { QuestradeAuthError } from '../../../src/integrations/questrade/source/errors';
import accountService from '../../../src/services/common/accountService';
import { showMonarchSecuritySelector } from '../../../src/ui/components/securitySelector';
import { useSource } from '../../helpers/accountSource';
import { activity, order } from './helpers';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn(), getTodayLocal: vi.fn(() => '2026-03-10') }));
vi.mock('../../../src/services/common/accountService', () => ({
  default: { getAccountData: vi.fn(), getHoldingMapping: vi.fn() },
}));
vi.mock('../../../src/ui/components/securitySelector', () => ({ showMonarchSecuritySelector: vi.fn() }));
vi.mock('../../../src/ui/components/categorySelector', () => ({ showMonarchCategorySelector: vi.fn() }));
vi.mock('../../../src/api/monarch', () => ({ default: {} }));

const onProgress = vi.fn();
const makeApi = (overrides = {}) => ({
  getBalances: vi.fn(async () => ({ totalEquity: { combined: [{ currencyCode: 'CAD', amount: 100 }] } })),
  getEquityHistory: vi.fn(async () => [{ date: '2026-03-09', totalEquity: 90 }]),
  getOrders: vi.fn(async () => [order()]),
  getActivity: vi.fn(async () => [activity()]),
  getActivityDetails: vi.fn(async () => activity({ settlementDate: '2026-03-06' })),
  getPositions: vi.fn(async () => [{ securityUuid: 's' }]),
  getAccounts: vi.fn(async () => [{ accountId: 'a', createdOn: '2020-05-06T00:00:00' }]),
  ...overrides,
});
const { fetchTransactions } = useSource(source, syncHooks);
const openAccount = (api) => source.open(api, { accountId: 'a', displayName: 'A', known: {} });
const fetch = (api) => fetchTransactions(api, 'a', '2026-03-01', { onProgress });

beforeEach(() => {
  vi.clearAllMocks();
  accountService.getAccountData.mockReturnValue({ uploadedTransactions: [] });
});

describe('fetchTransactions', () => {
  it('merges orders and activity oldest first', async () => {
    const api = makeApi({
      getActivity: vi.fn(async () => [
        activity({ transactionUuid: 'late', transactionDate: '2026-03-08' }),
        activity({ transactionUuid: 'second', transactionDate: '2026-03-04' }),
        activity({ transactionUuid: 'first', transactionDate: '2026-03-04' }),
      ]),
      getActivityDetails: vi.fn(async () => null),
    });
    const result = await fetch(api);
    expect(result.settled.map((tx) => tx.referenceNumber)).toEqual(['first', 'second', 'order-1', 'late']);
    expect(result).toMatchObject({ pending: [], invalid: [] });
  });

  it('loads details in parallel and gives each transaction its own', async () => {
    const rows = ['1', '2'].map((n) =>
      activity({ transactionUuid: n, transactionUrl: `/v3/tx/${n}`, transactionType: 'FX conversion' }),
    );
    const waiting = {};
    const api = makeApi({
      getOrders: vi.fn(async () => []),
      getActivity: vi.fn(async () => rows),
      // The second is answered first, and the first cannot be loaded
      getActivityDetails: vi.fn(
        (url) =>
          new Promise((resolve, reject) => {
            waiting[url] = { resolve, reject };
            if (!waiting['/v3/tx/2']) return;
            waiting['/v3/tx/2'].resolve({ ...rows[1], fx: { rate: 1 } });
            waiting['/v3/tx/1'].reject(new Error('down'));
          }),
      ),
    });
    const result = await fetch(api);
    expect(result.settled.map((tx) => tx.referenceNumber)).toEqual(['2']);
    expect(result.invalid.map(({ id }) => id)).toEqual(['1']);
  });

  it('leaves out the trade of an order that was uploaded before', async () => {
    accountService.getAccountData.mockReturnValue({ uploadedTransactions: [{ id: 'order-1', date: '2026-03-05' }] });
    const trade = activity({
      transactionUuid: 'trade',
      transactionType: 'Trades',
      action: 'Buy',
      symbol: 'AAA',
      transactionDate: '2026-03-05',
    });
    const result = await fetch(makeApi({ getActivity: vi.fn(async () => [trade]) }));
    expect(result.settled.map((tx) => tx.referenceNumber)).toEqual(['order-1']);
  });

  describe('orders that took long to be filled', () => {
    const BUY = { transactionType: 'Trades', action: 'Buy', symbol: 'AAA', transactionDate: '2026-03-05' };
    const orders = [
      order({ orderUuid: 'new' }),
      order({ orderUuid: 'old' }),
      order({ orderUuid: 'open', status: 'Open' }),
    ];

    it('are left out when their trade was uploaded before', async () => {
      accountService.getAccountData.mockReturnValue({ uploadedTransactions: ['trade'] });
      const getActivity = vi.fn(async () => [activity({ ...BUY, transactionUuid: 'trade' })]);
      const api = makeApi({ getActivity, getOrders: vi.fn(async () => orders) });
      expect((await fetch(api)).settled.map((tx) => tx.referenceNumber)).toEqual(['old']);
    });

    it('stay when they were uploaded themselves', async () => {
      accountService.getAccountData.mockReturnValue({ uploadedTransactions: ['trade', 'new', 'old'] });
      const getActivity = vi.fn(async () => [activity({ ...BUY, transactionUuid: 'trade' })]);
      const api = makeApi({ getActivity, getOrders: vi.fn(async () => orders) });
      expect((await fetch(api)).settled).toHaveLength(2);
    });
  });

  it('loads the last days in any case, and gives Monarch only its own', async () => {
    const api = makeApi({
      getActivity: vi.fn(async () => [activity(), activity({ transactionUuid: 'o', transactionDate: '2026-03-03' })]),
      getOrders: vi.fn(async () => [order(), order({ orderUuid: 'o2', updatedDateTime: '2026-03-03T23:00:00Z' })]),
    });
    vi.useFakeTimers({ now: new Date('2026-03-10T12:00:00Z'), toFake: ['Date'] });
    const { settled } = await fetchTransactions(api, 'a', '2026-03-04', { onProgress });
    vi.useRealTimers();
    expect(settled.map((tx) => tx.referenceNumber)).toEqual(['tx-1', 'order-1']);
    expect(api.getActivity).toHaveBeenCalledWith('a', '2026-03-03');
    expect(api.getOrders).toHaveBeenCalledWith('a', '2026-03-03');
  });

  it('loads details only for transactions not uploaded yet', async () => {
    accountService.getAccountData.mockReturnValue({ uploadedTransactions: ['tx-1'] });
    const api = makeApi();
    const result = await fetch(api);
    expect(api.getActivityDetails).not.toHaveBeenCalled();
    expect(result.settled).toHaveLength(2);
  });

  it('falls back to the list row when details fail', async () => {
    const result = await fetch(
      makeApi({
        getActivityDetails: vi.fn(async () => {
          throw new Error('down');
        }),
      }),
    );
    const { settled } = syncHooks.processTransactions(result.settled, [], { includePending: false });
    expect(settled.find((tx) => tx.referenceNumber === 'tx-1').amount).toBe(5);
  });

  it('holds back a currency conversion whose details are missing', async () => {
    const fx = activity({ transactionType: 'FX conversion', action: 'FXT', transactionUrl: undefined });
    const result = await fetch(makeApi({ getActivity: vi.fn(async () => [fx]) }));
    expect(result.settled.map((tx) => tx.referenceNumber)).toEqual(['order-1']);
    expect(result.invalid).toEqual([expect.objectContaining({ id: 'tx-1', date: '2026-03-04' })]);
  });

  it.each([
    [
      'session',
      {
        getActivityDetails: vi.fn(async () => {
          throw new QuestradeAuthError('expired');
        }),
      },
    ],
    [
      'activity',
      {
        getActivity: vi.fn(async () => {
          throw new Error('expired');
        }),
      },
    ],
    [
      'orders',
      {
        getOrders: vi.fn(async () => {
          throw new Error('expired');
        }),
      },
    ],
  ])('fails as a whole when the %s is unavailable', async (_name, overrides) => {
    await expect(fetch(makeApi(overrides))).rejects.toThrow('expired');
  });
});

describe('transaction hooks', () => {
  it('gives raw and processed transactions the same ID', async () => {
    const { settled: raw } = await fetch(makeApi());
    const { settled, pending } = syncHooks.processTransactions(raw, [], { includePending: true });
    expect(settled.map(syncHooks.getSettledRefId)).toEqual(raw.map(syncHooks.getSettledRefId));
    expect(settled.map(syncHooks.getSettledRefId)).toEqual(['tx-1', 'order-1']);
    expect(pending).toEqual([]);
    expect(syncHooks.getSettledRefId({})).toBe('');
    expect(syncHooks.getPendingRefId({})).toBe('');
    expect(syncHooks.buildTransactionNotes(settled[0])).toBe('Example dividend\nSettlement Date: 2026-03-06');
    expect(syncHooks.buildTransactionNotes({})).toBe('');
  });

  it('resolves activity categories without asking', async () => {
    const [tx] = await syncHooks.resolveCategories([{ autoCategory: 'Sell', orderAction: null }], 'a');
    expect(tx.resolvedMonarchCategory).toBe('Sell');
  });
});

describe('balance history', () => {
  const load = async (api) =>
    (await openAccount(api).load('2026-03-01', { onProgress })).balanceHistory('2026-03-01', { onProgress });
  const down = vi.fn(async () => {
    throw new Error('down');
  });

  it("returns past equity and ends with today's balance", async () => {
    const api = makeApi({
      getEquityHistory: vi.fn(async () => [
        { date: '2026-03-08', totalEquity: 80 },
        { date: '2026-03-09', totalEquity: null },
        { totalEquity: 1 },
        { date: '2026-03-10', totalEquity: 95 },
      ]),
    });
    await expect(load(api)).resolves.toEqual([
      { date: '2026-03-08', amount: 80 },
      { date: '2026-03-10', amount: 100 },
    ]);
    expect(api.getEquityHistory).toHaveBeenCalledWith('a', '2026-03-01', '2026-03-10');
  });

  it("has today's balance on its own, for a first sync without history", async () => {
    const data = await openAccount(makeApi()).load('2026-03-01', { onProgress });
    expect(data.balance()).toBe(100);
  });

  it('does not need orders or activity', async () => {
    await expect(load(makeApi({ getOrders: down, getActivity: down }))).resolves.toHaveLength(2);
  });

  it.each(['getBalances', 'getEquityHistory'])('fails when %s does', async (method) => {
    await expect(load(makeApi({ [method]: down }))).rejects.toThrow('down');
  });
});

describe('account hooks', () => {
  it('suggests the account opening date', async () => {
    await expect(source.suggestStartDate(makeApi(), 'a')).resolves.toEqual({
      date: '2020-05-06',
      description: 'Account opening date',
    });
    await expect(source.suggestStartDate(makeApi(), 'unknown')).resolves.toBeNull();
    await expect(
      source.suggestStartDate(
        makeApi({
          getAccounts: async () => {
            throw new Error('x');
          },
        }),
        'a',
      ),
    ).resolves.toBeNull();
  });

  it('stores the account under the ID earlier versions used', () => {
    expect(syncHooks.buildAccountEntry({ accountId: 'a', displayName: 'Mine', number: '1' })).toMatchObject({
      id: 'a',
      key: 'a',
      nickname: 'Mine',
      number: '1',
    });
  });
});

describe('holdings', () => {
  const hooks = syncHooks.holdingsHooks;
  const position = { securityUuid: 's', openQuantity: 3, averagePrice: 7, security: { symbol: 'AAA' } };

  it('reads positions', async () => {
    const api = makeApi();
    const data = await openAccount(api).load('2026-03-01', { onProgress });
    expect(api.getPositions).not.toHaveBeenCalled();
    await expect(data.positions()).resolves.toEqual([{ securityUuid: 's' }]);
    await data.positions();
    expect(api.getPositions).toHaveBeenCalledTimes(1);
    expect(hooks.getPositionKey(position)).toBe('s');
    expect(hooks.getAutoRepairSourceId(position)).toBe('s');
    expect(hooks.getDisplaySymbol(position)).toBe('AAA');
    expect(hooks.getQuantity(position)).toBe(3);
    expect(hooks.buildHoldingUpdate(position)).toEqual({ quantity: 3, costBasis: 7 });
  });

  it('copes with an empty position', () => {
    expect(hooks.getPositionKey({})).toBeUndefined();
    expect(hooks.getAutoRepairSourceId({})).toBeNull();
    expect(hooks.getDisplaySymbol({})).toBeNull();
    expect(hooks.getQuantity({})).toBe(0);
    expect(hooks.buildHoldingUpdate({})).toEqual({ quantity: 0, costBasis: 0 });
  });

  it('uses the saved security, else asks', async () => {
    accountService.getHoldingMapping.mockReturnValueOnce({ securityId: 'saved' });
    await expect(hooks.resolveSecurityMapping('a', position)).resolves.toBe('saved');

    accountService.getHoldingMapping.mockReturnValue(null);
    showMonarchSecuritySelector.mockImplementationOnce((_position, done) => done({ id: 42 }));
    await expect(hooks.resolveSecurityMapping('a', position)).resolves.toBe('42');
    showMonarchSecuritySelector.mockImplementationOnce((_position, done) => done(null));
    await expect(hooks.resolveSecurityMapping('a', position)).resolves.toBeNull();
    await expect(hooks.resolveSecurityMapping('a', {})).rejects.toThrow('no security ID');
  });
});
