import questradeSource from '../../src/integrations/questrade/source/accountSource';
import { createApi } from '../../src/integrations/questrade/source/api';
import tdSource from '../../src/integrations/tdwebbroker/source/accountSource';
import { rememberAccounts } from '../../src/integrations/wealthsimple/knownAccounts';
import wealthsimple from '../../src/integrations/wealthsimple/sinks/fistful/bankFacts';
import { loadFeed } from '../../src/integrations/wealthsimple/source/feed';
import webull from '../../src/integrations/webull/sinks/fistful/bankFacts';
import { useSource } from '../helpers/accountSource';
import { useBankDay } from '../helpers/bankFacts';
import { safeFetchStatementData } from '../../src/integrations/webull/source/statements';
import { loadBalanceHistory } from '../../src/integrations/wealthsimple/source/balanceHistory';
import { fetchPositions } from '../../src/integrations/wealthsimple/source/holdings';

vi.mock('../../src/integrations/wealthsimple/source/feed', () => ({ loadFeed: vi.fn(async () => []) }));
vi.mock('../../src/integrations/wealthsimple/source/balanceHistory', () => ({ loadBalanceHistory: vi.fn() }));
vi.mock('../../src/integrations/wealthsimple/source/holdings', () => ({ fetchPositions: vi.fn() }));
vi.mock('../../src/integrations/webull/source/statements', async (original) => ({
  ...(await original()),
  safeFetchStatementData: vi.fn(),
}));
vi.mock('../../src/integrations/questrade/source/auth', async (original) => ({
  ...(await original()),
  waitForAuthorization: vi.fn(async () => 'Bearer x'),
}));

const questrade = useSource(questradeSource);
const td = useSource(tdSource);
const money = (amount, currency = 'CAD') => ({ amount, currency });
const cash = (currency, amount) => ({
  security: { type: 'cash', symbol: currency, currency },
  quantity: amount,
  value: money(amount, currency),
});

describe('holdings for Fistful', () => {
  useBankDay('2026-03-15T12:00:00');

  describe('from Wealthsimple', () => {
    let balance;
    beforeEach(() => {
      balance = 500;
      loadFeed.mockResolvedValue([]);
      loadBalanceHistory.mockResolvedValue([]);
      rememberAccounts([
        { id: 'inv', type: 'SELF_DIRECTED_TFSA', currency: 'CAD', createdAt: '2026-01-01T00:00:00Z' },
        { id: 'chq', type: 'CASH', currency: 'CAD', createdAt: '2026-01-01T00:00:00Z' },
      ]);
    });
    afterEach(() => rememberAccounts([]));
    const api = {
      getAccounts: vi.fn(async () => []),
      getBalance: vi.fn(async () => ({ currentBalance: balance, currency: 'CAD' })),
    };
    const read = async (id = 'inv') => (await wealthsimple.read(api, id, '2026-03')).holdings;
    const stock = {
      security: {
        id: 'sec-1',
        securityType: 'EQUITY',
        stock: { symbol: 'FOO', name: 'Foo Inc', primaryExchange: 'TSX' },
      },
      quantity: '10.50',
      averagePrice: money('4'),
      totalValue: money('63.00'),
    };

    const noCash = { security: { id: 'sec-c-cad', securityType: 'CURRENCY' }, cashBalance: 0 };

    it('lists securities, and cash by currency', async () => {
      fetchPositions.mockResolvedValue([
        stock,
        { security: { id: 'sec-c-cad', securityType: 'CURRENCY' }, cashBalance: -12.5 },
        { security: { id: 'sec-c-usd', securityType: 'CURRENCY' }, cashBalance: 0 },
      ]);
      expect(await read()).toEqual({
        what: 'holdings',
        date: '2026-03-15',
        positions: [
          {
            security: { type: 'stock', id: 'sec-1', symbol: 'FOO', name: 'Foo Inc', market: 'TSX', currency: 'CAD' },
            quantity: '10.5',
            averageCost: money('4'),
            value: money('63'),
          },
          cash('CAD', '-12.5'),
        ],
      });
    });

    it('knows what was sold short, and leaves out a cost in another currency', async () => {
      fetchPositions.mockResolvedValue([
        { ...stock, positionDirection: 'SHORT', totalValue: money('63', 'USD') },
        {
          ...stock,
          security: { id: 'o', securityType: 'OPTION', optionDetails: { osiSymbol: 'FOO  270115C00050000' } },
        },
        noCash,
      ]);
      const { positions } = await read();
      expect(positions[0]).toMatchObject({ quantity: '-10.5', value: money('-63', 'USD') });
      expect(positions[0]).not.toHaveProperty('averageCost');
      expect(positions[1].security).toMatchObject({ type: 'option', symbol: 'FOO  270115C00050000' });
    });

    it('believes in cash alone only when it is the whole balance', async () => {
      const onlyCash = { positions: [{ security: { id: 'sec-c-cad', securityType: 'CURRENCY' }, cashBalance: 500 }] };
      fetchPositions.mockResolvedValue(onlyCash);
      expect((await read()).positions).toEqual([cash('CAD', '500')]);
      balance = 900;
      expect(await read()).toBeUndefined();
      fetchPositions.mockResolvedValue({ positions: [] });
      expect(await read()).toBeUndefined();
      balance = 0;
      expect((await read()).positions).toEqual([]);
    });

    it('sends nothing of a list that is not whole', async () => {
      fetchPositions.mockResolvedValue({ positions: [stock], error: 'Cash: no answer' });
      expect(await read()).toBeUndefined();
      // Wealthsimple said nothing about the cash
      fetchPositions.mockResolvedValue([stock]);
      expect(await read()).toBeUndefined();
      fetchPositions.mockResolvedValue([noCash, stock, { security: { id: 'x' } }]);
      expect(await read()).toBeUndefined();
      fetchPositions.mockRejectedValue(new Error('down'));
      expect(await read()).toBeUndefined();
    });

    it('does not ask for those of a chequing account', async () => {
      fetchPositions.mockClear();
      expect(await read('chq')).toBeUndefined();
      expect(fetchPositions).not.toHaveBeenCalled();
    });
  });

  it('come from Webull with what they are worth', async () => {
    safeFetchStatementData.mockResolvedValue({ rows: [], invalid: [], checkpoints: [], isWhole: true });
    let isWhole = true;
    const ticker = { tickerId: '913', symbol: 'FOO', name: 'Foo Inc', disExchangeCode: 'NASDAQ' };
    const api = {
      getOrders: async () => [],
      getFundingTransfers: async () => [],
      getBalance: async () => ({ currentBalance: 1 }),
      getPositions: async () => ({
        isWhole,
        positions: [
          { tickerType: 'EQUITY', currency: 'USD', quantity: '3', costPrice: '10.10', marketValue: '36.60', ticker },
          { currency: 'CAD', items: [{ ticker: { ...ticker, tickerId: '914' }, quantity: '1', marketValue: '5' }] },
        ],
        currencyCapital: [
          { currency: 'cad', totalCash: '0.00' },
          { currency: 'USD', totalCash: '7.25' },
        ],
      }),
    };
    const { positions } = (await webull.read(api, 'W1', '2026-03')).holdings;
    expect(positions).toEqual([
      {
        security: { type: 'stock', id: '913', symbol: 'FOO', name: 'Foo Inc', market: 'NASDAQ', currency: 'USD' },
        quantity: '3',
        averageCost: money('10.1', 'USD'),
        value: money('36.6', 'USD'),
      },
      expect.objectContaining({ quantity: '1', value: money('5') }),
      cash('USD', '7.25'),
    ]);
    isWhole = false;
    expect((await webull.read(api, 'W1', '2026-03')).holdings).toBeUndefined();
  });

  it('come from TD in the currency of the account side', async () => {
    let cashBalance = 20;
    let snapshotCash = 8;
    let isListed = true;
    const records = [
      { securityId: 'A1', symbol: 'FOO', description: 'FOO INC', quantity: 4, averageCost: 2, marketValue: 12 },
      { securityId: 'B2', symbol: 'BAR', quantity: 1 },
    ];
    const api = {
      getAccount: async () => ({ accountId: 'T', currency: 'USD' }),
      searchActivity: async () => [],
      getOpenOrders: async () => [],
      getBalanceTrend: async () => ({ currency: 'USD', points: [] }),
      getBalanceSnapshot: async () => ({ totalMarketValue: 32, cashBalance: snapshotCash }),
      getFxRate: async () => 1.25,
      getPositions: async () => ({ currency: 'USD', records, isListed, cashBalance }),
    };
    const read = async () => (await td.read(api, 'T', '2026-03')).holdings?.positions;
    expect(await read()).toEqual([
      {
        security: { type: 'other', id: 'A1', symbol: 'FOO', name: 'FOO INC', currency: 'USD' },
        quantity: '4',
        averageCost: money('2', 'USD'),
        value: money('12', 'USD'),
      },
      { security: { type: 'other', id: 'B2', symbol: 'BAR', currency: 'USD' }, quantity: '1' },
      cash('USD', '20'),
    ]);
    cashBalance = null;
    expect((await read()).at(-1)).toEqual(cash('USD', '8'));
    snapshotCash = null;
    expect(await read()).toBeUndefined();
    snapshotCash = 8;
    isListed = false;
    expect(await read()).toBeUndefined();
  });

  describe('from Questrade', () => {
    let answers;
    beforeEach(() => {
      answers = {
        '/v1/positions': {
          data: [
            {
              securityUuid: 'u1',
              openQuantity: 3,
              averagePrice: 7,
              marketValue: 30,
              security: { symbol: 'FOO.TO', displayName: 'Foo Inc', currency: 'CAD' },
            },
            {
              securityUuid: 'u2',
              openQuantity: -1,
              marketValue: { amount: -9, currencyCode: 'USD' },
              security: { symbol: 'BAR' },
            },
          ],
        },
        balances: {
          totalEquity: { combined: [{ currencyCode: 'CAD', amount: 100 }] },
          cash: {
            combined: [{ currencyCode: 'CAD', amount: 80 }],
            perCurrency: [
              { currencyCode: 'CAD', amount: 80 },
              { currencyCode: 'USD', amount: 0 },
            ],
          },
        },
      };
    });
    const api = createApi({
      request: async ({ url }) => {
        const body = url.includes('/balances?')
          ? answers.balances
          : url.includes('/v1/positions')
            ? answers['/v1/positions']
            : url.endsWith('/v2/brokerage-accounts')
              ? []
              : { data: [] };
        return { status: 200, responseText: JSON.stringify(body) };
      },
    });
    const read = async () => (await questrade.read(api, 'k', '2026-03')).holdings;

    it('lists securities, and cash by currency', async () => {
      expect((await read()).positions).toEqual([
        {
          security: { type: 'other', id: 'u1', symbol: 'FOO.TO', name: 'Foo Inc', currency: 'CAD' },
          quantity: '3',
          averageCost: money('7'),
          value: money('30'),
        },
        {
          security: { type: 'other', id: 'u2', symbol: 'BAR', currency: 'USD' },
          quantity: '-1',
          value: money('-9', 'USD'),
        },
        cash('CAD', '80'),
      ]);
    });

    it('sends none when the cash of each currency is not known, but still the balance', async () => {
      delete answers.balances.cash;
      expect(await read()).toBeUndefined();
      expect((await questrade.read(api, 'k', '2026-03')).balances).toHaveLength(1);
    });
  });
});
