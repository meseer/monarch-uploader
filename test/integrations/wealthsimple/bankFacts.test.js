import source from '../../../src/integrations/wealthsimple/source/accountSource';
import { rememberAccounts } from '../../../src/integrations/wealthsimple/knownAccounts';
import wealthsimpleApi from '../../../src/integrations/wealthsimple/source/api';
import { useBankDay, withoutRaw } from '../../helpers/bankFacts';
import { useSource } from '../../helpers/accountSource';

vi.mock('../../../src/integrations/wealthsimple/source/api', () => ({
  default: { fetchCreditCardAccountSummary: vi.fn() },
}));

const loadFeed = vi.fn();
const loadBalanceHistory = vi.fn();
vi.mock('../../../src/integrations/wealthsimple/source/feed', () => ({
  openFeed: (id) => (from) => loadFeed(id, from),
}));
vi.mock('../../../src/integrations/wealthsimple/source/balanceHistory', () => ({
  openBalanceHistory: () => loadBalanceHistory,
}));

const bankFacts = useSource(source);
const NOON = '2026-03-05T18:00:00.000Z';
const row = (over = {}) => ({
  externalCanonicalId: 'row-1',
  occurredAt: NOON,
  amount: '25.50',
  amountSign: 'negative',
  currency: 'CAD',
  unifiedStatus: 'COMPLETED',
  type: 'WITHDRAWAL',
  subType: 'E_TRANSFER',
  ...over,
});
const cardRow = (over = {}) =>
  row({
    type: 'CREDIT_CARD',
    subType: 'PURCHASE',
    unifiedStatus: null,
    status: 'settled',
    spendMerchant: 'Cafe',
    ...over,
  });

describe('Wealthsimple for Fistful', () => {
  useBankDay('2026-03-15T12:00:00');

  const accounts = [
    { id: 'inv', type: 'SELF_DIRECTED_TFSA', nickname: 'Growth', currency: 'CAD', createdAt: '2024-05-06T00:00:00Z' },
    { id: 'card', type: 'CREDIT_CARD', nickname: '', currency: 'CAD' },
    { id: 'cash', type: 'CASH_USD', nickname: 'Dollars', currency: 'USD' },
    { id: 'odd', type: 'SOMETHING_NEW' },
  ];
  let api;
  beforeEach(() => {
    rememberAccounts(accounts);
    loadFeed.mockResolvedValue([]);
    loadBalanceHistory.mockResolvedValue([]);
    wealthsimpleApi.fetchCreditCardAccountSummary.mockResolvedValue({
      currentCards: [{ cardNumberLast4Digits: '0009' }],
    });
    api = {
      getAccounts: vi.fn(async () => accounts),
      getBalance: vi.fn(async () => ({ currentBalance: -31, currency: 'CAD' })),
      getCreditLimit: vi.fn(async () => 8000),
    };
  });
  afterEach(() => rememberAccounts([]));
  const readOne = async (over, account = 'inv') => {
    loadFeed.mockResolvedValue([row(over)]);
    return withoutRaw((await bankFacts.read(api, account, '2026-03')).transactions[0] ?? {});
  };

  it('describes the accounts', async () => {
    expect(await bankFacts.describeAccount(api, 'inv', 'x')).toEqual({
      institution: 'wealthsimple',
      number: 'inv',
      name: 'Growth',
      type: 'investment',
      bankType: 'SELF_DIRECTED_TFSA',
      plan: 'tfsa',
      currency: 'CAD',
      opened: '2024-05-06',
    });
    expect(await bankFacts.describeAccount(api, 'card', 'My card')).toMatchObject({
      name: 'My card',
      type: 'credit_card',
      last4: '0009',
    });
    expect(await bankFacts.describeAccount(api, 'cash', 'x')).toMatchObject({ type: 'chequing', currency: 'USD' });
    expect(await bankFacts.describeAccount(api, 'odd', 'x')).toMatchObject({ type: 'other', currency: 'CAD' });
  });

  it('describes one that is not listed any more, and a card without its digits', async () => {
    rememberAccounts([]);
    api.getAccounts.mockResolvedValue([]);
    const known = { id: 'gone', type: 'HISA_PORTFOLIO_NON_REGISTERED', nickname: 'Rainy day' };
    expect(await bankFacts.describeAccount(api, 'gone', 'x', known)).toMatchObject({
      name: 'Rainy day',
      type: 'savings',
    });
    expect(await bankFacts.describeAccount(api, 'gone', 'Name')).toMatchObject({ name: 'Name', type: 'other' });
    rememberAccounts(accounts);
    wealthsimpleApi.fetchCreditCardAccountSummary.mockRejectedValue(new Error('down'));
    expect(await bankFacts.describeAccount(api, 'card', 'x')).not.toHaveProperty('last4');
  });

  it('reads whole months', async () => {
    expect(await bankFacts.read(api, 'inv', '2026-02')).toMatchObject({ from: '2026-02', complete: true });
    expect(loadFeed).toHaveBeenLastCalledWith('inv', '2026-01-01');
  });

  it('does not ask again for a feed that could not be loaded', async () => {
    loadFeed.mockRejectedValueOnce(new Error('feed down'));
    await expect(bankFacts.read(api, 'inv', '2026-02')).rejects.toThrow('feed down');
    expect(loadFeed).toHaveBeenCalledTimes(1);
  });

  it('reads money sent to a person', async () => {
    expect(await readOne({ eTransferName: 'Sam Sample', p2pMessage: 'Dinner', reference: 'R1' })).toEqual({
      id: 'row-1',
      idFrom: 'bank',
      status: 'posted',
      date: '2026-03-05',
      at: NOON,
      kind: 'payment',
      bankType: 'WITHDRAWAL: E_TRANSFER',
      amount: { amount: '-25.5', currency: 'CAD' },
      description: 'Sam Sample',
      party: { name: 'Sam Sample' },
      memo: 'Dinner',
      details: [{ name: 'Reference', value: 'R1' }],
    });
  });

  it.each([
    ['DEPOSIT', 'AFT', 'payment'],
    ['DEPOSIT', null, 'transfer'],
    ['INTEREST', null, 'interest'],
    ['REIMBURSEMENT', 'CASHBACK', 'reward'],
    ['REIMBURSEMENT', 'ATM', 'refund'],
    ['RESP_GRANT', 'CESG', 'grant'],
    ['NON_RESIDENT_TAX', null, 'tax'],
    ['SOMETHING_NEW', null, 'other'],
  ])('knows %s %s as %s', async (type, subType, kind) => {
    expect(await readOne({ type, subType })).toMatchObject({ kind });
  });

  it('takes the status of the feed, and leaves out what was refused', async () => {
    expect(await readOne({ unifiedStatus: 'IN_PROGRESS' })).toMatchObject({ status: 'pending' });
    expect(await readOne({ unifiedStatus: 'REJECTED' })).toEqual({});
    expect(await readOne({ unifiedStatus: null, status: 'settled' })).toMatchObject({ status: 'posted' });
    expect(await readOne({ type: 'REIMBURSEMENT', subType: 'ATM', unifiedStatus: null })).toMatchObject({
      status: 'posted',
    });
  });

  it('knows a card purchase again once it has settled under a longer id', async () => {
    const pending = await readOne(cardRow({ externalCanonicalId: 'card-1-ABC', status: 'authorized' }), 'card');
    const posted = await readOne(cardRow({ externalCanonicalId: 'card-1-ABC-0tk4pfcsob83' }), 'card');
    expect([pending.status, posted.status]).toEqual(['pending', 'posted']);
    expect(posted.matchKeys[0]).toBe(pending.matchKeys[0]);
    expect(posted).toMatchObject({ kind: 'purchase', description: 'Cafe', party: { name: 'Cafe' } });
    expect(await readOne(cardRow({ status: 'declined' }), 'card')).toEqual({});
    const prepaid = { type: 'SPEND', subType: 'PREPAID', status: 'authorized', unifiedStatus: 'COMPLETED' };
    expect(await readOne(prepaid, 'cash')).toMatchObject({ status: 'pending', kind: 'purchase' });
  });

  it('reads trades with the way the shares went', async () => {
    const trade = { subType: 'MARKET_ORDER', assetSymbol: 'XEQT', securityId: 'sec-1', assetQuantity: 3 };
    expect(await readOne({ ...trade, type: 'DIY_BUY' })).toMatchObject({
      kind: 'buy',
      description: 'Market order XEQT',
      securities: [{ security: { type: 'other', id: 'sec-1', symbol: 'XEQT' }, quantity: '3' }],
    });
    expect((await readOne({ ...trade, type: 'DIY_SELL', amountSign: 'positive' })).securities[0].quantity).toBe('-3');
    // Wealthsimple lists both as positive
    const bought = await readOne({ ...trade, type: 'MANAGED_BUY', amount: '40', amountSign: 'positive' });
    expect(bought.amount.amount).toBe('-40');
    expect((await readOne({ ...trade, type: 'MANAGED_SELL', amount: '40' })).amount.amount).toBe('40');
    const option = await readOne({ ...trade, type: 'OPTIONS_BUY', strikePrice: '50', contractType: 'CALL' });
    expect(option.securities[0].security.type).toBe('option');
    expect(option.details).toEqual([
      { name: 'Strike price', value: '50' },
      { name: 'Contract', value: 'CALL' },
    ]);
    expect((await readOne({ ...trade, type: 'CORPORATE_ACTION', amount: null })).securities).toEqual([
      { security: { type: 'other', id: 'sec-1', symbol: 'XEQT' } },
    ]);
  });

  it('moves no money when one coin is changed for another', async () => {
    const swap = { type: 'CRYPTO_BUY', subType: 'SWAP_MARKET_ORDER', assetSymbol: 'BTC', counterAssetSymbol: 'ETH' };
    const read = await readOne({ ...swap, assetQuantity: '0.004' });
    expect(read.kind).toBe('conversion');
    expect(read).not.toHaveProperty('amount');
    expect(read.securities).toEqual([
      { security: { type: 'crypto', symbol: 'BTC' } },
      { security: { type: 'crypto', symbol: 'ETH' }, quantity: '0.004' },
    ]);
  });

  it('puts a dividend on the day it is paid', async () => {
    const dividend = {
      type: 'DIVIDEND',
      subType: null,
      amountSign: 'positive',
      payableDate: '2026-03-09',
      assetSymbol: 'XYZ',
    };
    expect(await readOne({ ...dividend, grossDividendRate: '0.215' })).toMatchObject({
      date: '2026-03-09',
      kind: 'dividend',
      amount: { amount: '25.5' },
      description: 'Dividend XYZ',
      details: [{ name: 'Per share', value: '0.215' }],
    });
  });

  it('finds a dividend that the feed has in the month before it is paid', async () => {
    const dividend = { type: 'DIVIDEND', subType: null, amountSign: 'positive', assetSymbol: 'XYZ' };
    loadFeed.mockResolvedValue([
      row({
        ...dividend,
        externalCanonicalId: 'next',
        occurredAt: '2026-02-27T18:00:00.000Z',
        payableDate: '2026-03-02',
      }),
      row({ ...dividend, externalCanonicalId: 'before', occurredAt: NOON, payableDate: '2026-02-27' }),
      row({ externalCanonicalId: 'old', occurredAt: '2026-02-27T18:00:00.000Z' }),
    ]);
    const { from, transactions } = await bankFacts.read(api, 'inv', '2026-03');
    expect(loadFeed).toHaveBeenLastCalledWith('inv', '2026-01-29');
    expect(from).toBe('2026-03');
    expect(transactions.map(({ id, date }) => [id, date])).toEqual([['next', '2026-03-02']]);
  });

  it('keeps the other side of an amount in another currency', async () => {
    const other = { counterPartyCurrency: 'USD', counterPartyCurrencyAmount: '18.20' };
    expect((await readOne(other)).original).toEqual({ amount: '-18.2', currency: 'USD' });
    expect((await readOne({ ...other, amountSign: 'positive' })).original.amount).toBe('18.2');
    expect(await readOne({ ...other, counterPartyCurrency: 'CAD' })).not.toHaveProperty('original');
  });

  it('tells about a row without a date', async () => {
    loadFeed.mockResolvedValue([row({ occurredAt: null })]);
    expect(await bankFacts.read(api, 'inv', '2026-03')).toMatchObject({
      transactions: [],
      skipped: [{ description: 'E transfer', reason: 'It has no date.' }],
    });
  });

  it('gives what a card owes today, with its limit', async () => {
    expect((await bankFacts.read(api, 'card', '2026-03')).balances).toEqual([
      {
        what: 'balances',
        period: '2026-03-15',
        currency: 'CAD',
        points: [{ date: '2026-03-15', amount: '-31', limit: '8000' }],
      },
    ]);
  });

  it("gives Wealthsimple's own history of the others, or today's balance without one", async () => {
    api.getBalance.mockResolvedValue({ currentBalance: 101, currency: 'USD' });
    loadBalanceHistory.mockResolvedValue([
      { date: '2026-02-28', amount: 99 },
      { date: '2026-03-01', amount: 100 },
      { date: '2026-03-15', amount: 101 },
    ]);
    const points = [
      { date: '2026-03-01', amount: '100' },
      { date: '2026-03-15', amount: '101' },
    ];
    expect((await bankFacts.read(api, 'cash', '2026-03')).balances).toEqual([
      { what: 'balances', period: '2026-03', currency: 'USD', points },
    ]);
    loadBalanceHistory.mockRejectedValue(new Error('No balance history available'));
    expect((await bankFacts.read(api, 'cash', '2026-03')).balances[0].points).toEqual([points[1]]);
  });
});
