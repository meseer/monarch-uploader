import source from '../../../src/integrations/tdwebbroker/source/accountSource';
import { useSource } from '../../helpers/accountSource';
import { useBankDay, withoutRaw } from '../../helpers/bankFacts';
import { activity, CAD_NO } from './helpers';

const order = (over = {}) => ({
  id: 'o-1',
  orderNumber: 'AB-1234',
  accountNumber: CAD_NO,
  orderSubmissionDate: '2026-01-19T00:00:00-0500',
  orderStatus: 'OPEN',
  quantity: 10,
  security: { symbol: 'XEQT', market: 'TSX', description: 'ISHARES EQUITY' },
  extendedTerms: { orderAction: 'BUY', orderType: 'LIMIT', limitPrice: 30 },
  orderEstimate: { total: 309.99 },
  ...over,
});

const { read: readFacts, describeAccount } = useSource(source);

describe('TD WebBroker for Fistful', () => {
  useBankDay('2026-01-20T12:00:00');

  let account;
  let history;
  let todays;
  let api;
  beforeEach(() => {
    account = { accountId: CAD_NO, currency: 'CAD', typeCode: 'SDRSP', nickname: 'Retirement ' };
    history = [];
    todays = [];
    api = {
      getAccount: vi.fn(async () => account),
      searchActivity: vi.fn(async (_id, range) => (range ? history : todays)),
      getOpenOrders: vi.fn(async () => []),
      getBalanceTrend: vi.fn(async () => ({ currency: 'CAD', points: [] })),
      getBalanceSnapshot: vi.fn(async () => ({ totalMarketValue: 1234.5 })),
      getFxRate: vi.fn(async () => 1),
    };
  });
  const read = (from = '2026-01') => readFacts(api, CAD_NO, from);
  const readOne = async (over) => {
    history = [activity(over)];
    return withoutRaw((await read()).transactions[0]);
  };

  it('describes one currency side of an account', async () => {
    expect(await describeAccount(api, CAD_NO, 'TD RRSP (CAD)')).toEqual({
      institution: 'tdwebbroker',
      number: CAD_NO,
      name: 'Retirement (CAD)',
      type: 'investment',
      bankType: 'SDRSP',
      plan: 'rrsp',
      currency: 'CAD',
    });
    account = { ...account, nickname: '', typeCode: 'MARGIN', currency: 'USD' };
    const margin = await describeAccount(api, CAD_NO, 'TD Margin (USD)');
    expect(margin).toMatchObject({ name: 'TD Margin (USD)', currency: 'USD' });
    expect(margin).not.toHaveProperty('plan');
  });

  it('reads whole months, and no more than the two years that TD has', async () => {
    expect(await read()).toMatchObject({ from: '2026-01', complete: true });
    expect(api.searchActivity).toHaveBeenCalledWith(CAD_NO, { startDate: '2026-01-01', endDate: '2026-01-20' });
  });

  it('starts at the first whole month when the two years begin within one', async () => {
    history = [activity({ tradeDate: '2024-01-25T00:00:00-0500' })];
    api.getBalanceTrend.mockResolvedValue({
      currency: 'CAD',
      points: ['2024-01-25', '2024-02-01'].map((day) => ({ date: `${day}T00:00:00-0500`, value: 5 })),
    });
    for (const from of ['2015-06', '2024-01']) {
      const facts = await readFacts(api, CAD_NO, from);
      expect(facts.from).toBe('2024-02');
      expect(facts.transactions.map(({ date }) => date)).toEqual(['2024-01-25']);
      expect(facts.balances.map(({ period }) => period)).toEqual(['2024-02', '2026-01']);
    }
    expect((await read('2024-02')).from).toBe('2024-02');
  });

  it('reads a trade, with the commission inside the amount', async () => {
    const row = { action: 'BUY', symbol: 'XEQT', securityNumber: 'S1', description: 'XEQT AB-1234' };
    expect(await readOne({ ...row, quantity: 10, price: 29.5, commission: 9.99, netAmount: -304.99 })).toEqual({
      id: expect.stringMatching(/^made:/),
      idFrom: 'made',
      matchKeys: ['order|AB-1234', '2026-01-15|BUY|XEQT|10'],
      status: 'posted',
      date: '2026-01-15',
      settled: '2026-01-16',
      kind: 'buy',
      bankType: 'BUY',
      amount: { amount: '-304.99', currency: 'CAD' },
      fees: [{ amount: '-9.99', currency: 'CAD', name: 'Commission' }],
      description: 'XEQT AB-1234',
      securities: [
        {
          security: { type: 'other', id: 'S1', symbol: 'XEQT', currency: 'CAD' },
          quantity: '10',
          price: { amount: '29.5', currency: 'CAD' },
        },
      ],
    });
    const sale = await readOne({ ...row, action: 'SELL', quantity: 4, netAmount: 120 });
    expect(sale).toMatchObject({ kind: 'sell', amount: { amount: '120' }, securities: [{ quantity: '-4' }] });
  });

  it('moves no money when shares come from another broker', async () => {
    const row = await readOne({ securityNumber: 'S1', quantity: 25, netAmount: 700, description: '' });
    expect(row).not.toHaveProperty('amount');
    expect(row).toMatchObject({
      kind: 'transfer',
      description: 'TFR-IN S1',
      securities: [{ quantity: '25' }],
      details: [{ name: 'Value', value: '700 CAD' }],
    });
    const cash = await readOne({ netAmount: 500, settlementDate: undefined });
    expect(cash).toMatchObject({ kind: 'transfer', amount: { amount: '500' } });
    expect(cash).not.toHaveProperty('securities');
    expect(await readOne({ action: 'DIV', symbol: 'XEQT', quantity: 10, netAmount: 3 })).toMatchObject({
      kind: 'dividend',
      securities: [{ security: { symbol: 'XEQT' } }],
    });
  });

  it('gives a row of today the same id once it is final, whatever its words', async () => {
    todays = [activity({ tradeDate: '2026-01-20T00:00:00-0500', description: 'PROVISIONAL' })];
    const before = (await read()).transactions[0].id;
    history = [activity({ tradeDate: '2026-01-20T00:00:00-0500', description: 'FINAL WORDS' })];
    todays = [];
    expect((await read()).transactions.map(({ id }) => id)).toEqual([before]);
  });

  it('expects open orders, until their trade is in the activity', async () => {
    api.getOpenOrders.mockResolvedValue([
      order(),
      order({ id: 'o-2', orderNumber: '', orderStatus: 'FILLED', extendedTerms: { orderAction: 'SELL' } }),
      order({ id: 'o-3', orderStatus: 'CANCELLED' }),
    ]);
    const [open, filled, ...others] = (await read()).transactions.map(withoutRaw);
    expect(others).toEqual([]);
    expect(open).toEqual({
      id: 'o-1',
      idFrom: 'bank',
      matchKeys: ['order|AB-1234', '2026-01-19|BUY|XEQT|10'],
      status: 'expected',
      date: '2026-01-19',
      kind: 'buy',
      bankType: 'Order: BUY',
      amount: { amount: '-309.99', currency: 'CAD' },
      estimated: true,
      description: 'BUY 10 XEQT LIMIT',
      securities: [
        {
          security: { type: 'other', symbol: 'XEQT', name: 'ISHARES EQUITY', market: 'TSX', currency: 'CAD' },
          quantity: '10',
          price: { amount: '30', currency: 'CAD' },
        },
      ],
      details: [{ name: 'Status', value: 'OPEN' }],
    });
    // Without an estimate a sale has no usable amount, so that one is not listed
    expect(filled).toBeUndefined();

    history = [activity({ action: 'BUY', symbol: 'XEQT', quantity: 10, netAmount: -305, description: 'XEQT AB-1234' })];
    expect((await read()).transactions.map(({ status }) => status)).toEqual(['posted']);
  });

  it('waits for the trade of an order that is filled', async () => {
    const terms = { orderAction: 'SELL', limitPrice: 31 };
    api.getOpenOrders.mockResolvedValue([
      order({ orderStatus: 'FILLED', orderEstimate: undefined, extendedTerms: terms }),
    ]);
    expect((await read()).transactions).toMatchObject([
      { status: 'pending', kind: 'sell', amount: { amount: '310' }, securities: [{ quantity: '-10' }] },
    ]);
  });

  it('says that the list is not whole without the orders', async () => {
    api.getOpenOrders.mockRejectedValue(new Error('down'));
    expect(await read()).toMatchObject({ complete: false, transactions: [] });
  });

  it('tells which rows it could not read', async () => {
    history = [activity({ action: 'ZZZ', description: 'STRANGE' })];
    expect((await read()).skipped).toEqual([
      { date: '2026-01-15', description: 'STRANGE', reason: 'Action "ZZZ" is not supported yet.' },
    ]);
  });

  it("gives the balances of TD's chart, and today's", async () => {
    const points = [
      { date: '2025-12-31T00:00:00-0500', marketValue: 1 },
      { date: '2026-01-05T00:00:00-0500', marketValue: 1200 },
      { date: '2026-01-06T00:00:00-0500', marketChange: 3 },
    ];
    api.getBalanceTrend.mockResolvedValue({ currency: 'CAD', points });
    const days = async () => (await read()).balances.flatMap((month) => month.points.map(({ amount }) => amount));
    expect((await read()).balances).toEqual([
      {
        what: 'balances',
        period: '2026-01',
        currency: 'CAD',
        points: [
          { date: '2026-01-05', amount: '1200' },
          { date: '2026-01-20', amount: '1234.5' },
        ],
      },
    ]);
    api.getBalanceTrend.mockResolvedValue({ currency: 'USD', points });
    expect(await days()).toEqual(['1234.5']);
    api.getBalanceTrend.mockRejectedValue(new Error('down'));
    expect(await days()).toEqual(['1234.5']);
  });
});
