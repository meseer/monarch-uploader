import { webcrypto } from 'node:crypto';
import bankFacts from '../../../src/integrations/questrade/sinks/fistful/bankFacts';
import { QuestradeAuthError } from '../../../src/integrations/questrade/source/api';
import { activity, order } from './helpers';

describe('Questrade for Fistful', () => {
  let api;

  beforeAll(() => vi.stubGlobal('crypto', webcrypto));
  afterAll(() => vi.unstubAllGlobals());
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-03-06T12:00:00'), toFake: ['Date'] });
    api = {
      getAccounts: vi.fn(async () => [
        {
          accountId: 'k',
          key: 'k',
          name: 'Individual TFSA',
          number: '51234567',
          createdOn: '2025-04-05T00:00:00Z',
          accountType: 'TFSA',
        },
      ]),
      getActivity: vi.fn(async () => []),
      getActivityDetails: vi.fn(async () => ({})),
      getOrders: vi.fn(async () => []),
      getEquityHistory: vi.fn(async () => []),
      getBalance: vi.fn(async () => ({ currentBalance: 105 })),
    };
  });
  afterEach(() => vi.useRealTimers());

  const read = (from = '2026-02') => bankFacts.read(api, 'k', from);
  const readOne = async (over) => {
    api.getActivity.mockResolvedValueOnce([activity(over)]);
    return (await read()).transactions[0];
  };

  it('describes the account and its plan', async () => {
    expect(await bankFacts.describeAccount(api, 'k', 'Mine')).toEqual({
      institution: 'questrade',
      number: 'k',
      name: 'Individual TFSA',
      type: 'investment',
      bankType: 'TFSA',
      plan: 'tfsa',
      currency: 'CAD',
      last4: '4567',
      opened: '2025-04-05',
    });
  });

  it('reads everything since the account was opened when no month is given', async () => {
    expect((await bankFacts.read(api, 'k')).from).toBe('2025-04');
    expect(api.getActivity).toHaveBeenCalledWith('k', '2025-04-01');
  });

  it('reads a dividend, which names its security and moves none', async () => {
    const { raw: _raw, ...row } = await readOne({ price: { currencyCode: 'CAD', amount: 0.5 }, quantity: 10 });
    expect(row).toEqual({
      id: 'tx-1',
      idFrom: 'bank',
      status: 'posted',
      date: '2026-03-04',
      kind: 'dividend',
      bankType: 'Dividends: DIV',
      amount: { amount: '5', currency: 'CAD' },
      description: 'Example dividend',
      securities: [{ security: { type: 'other', symbol: 'BBB', currency: 'CAD' } }],
      details: [{ name: 'Per share', value: '0.5 CAD' }],
    });
  });

  it('reads a sale with its commission and settlement day from the details', async () => {
    api.getActivityDetails.mockResolvedValueOnce({ commission: 4.95, settlementDate: '2026-03-05' });
    const row = await readOne({
      transactionType: 'Trades',
      action: 'Sell',
      quantity: 3,
      price: { currencyCode: 'USD', amount: 7 },
      net: { currencyCode: 'USD', amount: 16.05 },
    });
    expect(row).toMatchObject({
      kind: 'sell',
      settled: '2026-03-05',
      amount: { amount: '16.05', currency: 'USD' },
      fees: [{ amount: '-4.95', currency: 'USD', name: 'Commission' }],
      securities: [{ quantity: '-3', price: { amount: '7', currency: 'USD' } }],
    });
  });

  it('reads both sides of a currency exchange', async () => {
    api.getActivityDetails.mockResolvedValueOnce({
      fx: { baseCurrency: { currencyCode: 'CAD', amount: 136 }, averageRate: 0.73 },
    });
    const row = await readOne({
      transactionType: 'FX conversion',
      action: 'FXT',
      net: { currencyCode: 'USD', amount: -100 },
    });
    expect(row).toMatchObject({
      kind: 'conversion',
      amount: { amount: '-100', currency: 'USD' },
      original: { amount: '-136', currency: 'CAD' },
    });
  });

  it.each([
    ['Deposits', 'CON', 'transfer'],
    ['Withdrawals', 'EFT', 'transfer'],
    ['Dividends', 'DIS', 'conversion'],
    ['Dividend reinvestment', 'REI', 'buy'],
    ['Fees and rebates', 'FCH', 'fee'],
    ['Fees and rebates', 'LFJ', 'other'],
    ['Other', 'GST', 'tax'],
    ['Interest', '', 'interest'],
    ['Something new', 'X', 'other'],
  ])('knows %s %s', async (transactionType, action, kind) =>
    expect((await readOne({ transactionType, action })).kind).toBe(kind),
  );

  it('leaves the amount out when no money moves', async () => {
    expect((await readOne({ net: { currencyCode: 'CAD', amount: 0 } })).amount).toBeUndefined();
  });

  it('shows an executed order as pending until its trade is in the activity', async () => {
    api.getOrders.mockResolvedValue([order(), order({ orderUuid: 'open', status: 'Open' })]);
    const [waiting] = (await read()).transactions;
    expect(waiting).toMatchObject({
      id: 'order-1',
      status: 'pending',
      kind: 'buy',
      date: '2026-03-05',
      securities: [{ security: { symbol: 'AAA', name: 'Example Fund' }, quantity: '10' }],
    });
    expect(waiting.amount).toBeUndefined();

    // An evening order has the next day in UTC
    for (const transactionDate of ['2026-03-05', '2026-03-04']) {
      const trade = { transactionType: 'Trades', action: 'Buy', symbol: 'AAA', transactionDate };
      api.getActivity.mockResolvedValueOnce([activity(trade)]);
      const { transactions } = await read();
      expect(transactions.map(({ id }) => id)).toEqual(['tx-1']);
      expect(waiting.matchKeys).toContain(transactions[0].matchKeys[0]);
    }
  });

  it("sends whole months of balances, with today's from the account", async () => {
    api.getEquityHistory.mockResolvedValueOnce([
      { date: '2026-03-05', totalEquity: 104 },
      { date: '2026-02-01', totalEquity: 100.5 },
      { date: '2026-03-06', totalEquity: 1 },
    ]);
    expect((await read()).balances).toEqual([
      { what: 'balances', period: '2026-02', currency: 'CAD', points: [{ date: '2026-02-01', amount: '100.5' }] },
      {
        what: 'balances',
        period: '2026-03',
        currency: 'CAD',
        points: [
          { date: '2026-03-05', amount: '104' },
          { date: '2026-03-06', amount: '105' },
        ],
      },
    ]);
  });

  it('leaves a row for the next sync when its details fail, and stops when signed out', async () => {
    api.getActivity.mockResolvedValue([activity()]);
    api.getActivityDetails.mockRejectedValueOnce(new Error('500'));
    const { transactions, skipped } = await read();
    expect(transactions).toEqual([]);
    expect(skipped).toEqual([{ date: '2026-03-04', description: 'Example dividend', reason: expect.any(String) }]);
    api.getActivityDetails.mockRejectedValueOnce(new QuestradeAuthError('expired'));
    await expect(read()).rejects.toThrow('expired');
  });
});
