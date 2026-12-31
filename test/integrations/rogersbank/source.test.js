import { webcrypto } from 'node:crypto';
import source from '../../../src/integrations/rogersbank/source/accountSource';

const activity = (over = {}) => ({
  date: '2026-03-02',
  activityStatus: 'APPROVED',
  activityType: 'TRANS',
  activityClassification: 'PURCHASE',
  referenceNumber: 'ref-1',
  cardNumber: '************1234',
  name: { nameOnCard: 'SAM MAPLE' },
  amount: { value: '12.30', currency: 'CAD' },
  merchant: { name: 'CAFE', categoryCode: '5814', categoryDescription: 'Fast food' },
  ...over,
});

describe('Rogers Bank as a source', () => {
  let answers;
  let api;

  beforeAll(() => vi.stubGlobal('crypto', webcrypto));
  afterAll(() => vi.unstubAllGlobals());
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-03-15T12:00:00'), toFake: ['Date'] });
    answers = [{ transactions: [activity()], truncated: false }];
    api = {
      getAccountDetails: vi.fn(async () => ({ balance: 50.5, creditLimit: 1000, openedDate: '2024-05-06' })),
      getTransactions: vi.fn(async () => answers.shift()),
    };
  });
  afterEach(() => vi.useRealTimers());

  const open = () => source.open(api, { accountId: '9', displayName: 'Red', known: {} });
  const load = (range) => open().load(range, { onProgress: () => {} });
  /** Everything from this month on, or all there is */
  const read = async (month) => {
    const from = month && `${month}-01`;
    return (await load(from ? { from } : { everything: true })).toFacts(from);
  };

  const readOne = async (over) => {
    answers = [{ transactions: [activity(over)], truncated: false }];
    return (await read('2026-02')).transactions[0];
  };

  it('describes the card', async () => {
    expect(await open().describe()).toEqual({
      institution: 'rogersbank',
      number: '9',
      name: 'Red',
      type: 'credit_card',
      currency: 'CAD',
      opened: '2024-05-06',
    });
  });

  it('reads whole months, or everything since the account was opened', async () => {
    expect(await read('2026-02')).toMatchObject({ from: '2026-02', complete: true });
    expect(api.getTransactions).toHaveBeenLastCalledWith('9', '2026-02-01', '2026-03-31');
    answers = [{ transactions: [], truncated: false }];
    expect(await read()).toMatchObject({ from: '2024-05' });
    expect(api.getTransactions).toHaveBeenLastCalledWith('9', '2024-05-01', '2026-03-31');
  });

  it('says what the bank says, with money spent as minus', async () => {
    const { raw, matchKeys, ...row } = await readOne();
    expect(row).toEqual({
      id: 'ref-1',
      idFrom: 'bank',
      status: 'posted',
      date: '2026-03-02',
      kind: 'purchase',
      bankType: 'TRANS',
      amount: { amount: '-12.3', currency: 'CAD' },
      description: 'CAFE',
      party: { name: 'CAFE' },
      bankCategory: { code: '5814', name: 'Fast food' },
      card: { holder: 'SAM MAPLE', last4: '1234' },
    });
    expect(raw).toEqual(activity());
    expect(matchKeys).toHaveLength(1);
  });

  it('gives a pending purchase and the settled one something in common', async () => {
    const settled = await readOne();
    const pending = await readOne({ activityStatus: 'PENDING', referenceNumber: undefined });
    expect(pending).toMatchObject({ status: 'pending', idFrom: 'made' });
    expect(pending.matchKeys).toEqual(settled.matchKeys);
  });

  it.each([
    ['fee', { activityClassification: 'FEES' }],
    ['cash', { activityClassification: 'CASH', activityCategory: 'CASH' }],
    ['interest', { activityClassification: 'INTEREST' }],
    ['card_payment', { activityClassification: 'PAYMENT', amount: { value: '-100' } }],
    ['reward', { activityCategory: 'CASH BACK', amount: { value: '-5' } }],
    ['refund', { amount: { value: '-5', currency: 'CAD' } }],
  ])('knows a %s', async (kind, over) => expect((await readOne(over)).kind).toBe(kind));

  it('tells a fee from the purchase with the same reference number', async () => {
    expect((await readOne({ activityClassification: 'FEES' })).id).toBe('ref-1:fee');
  });

  it('keeps the foreign amount with its rate and fee', async () => {
    const foreign = {
      originalAmount: { value: '10.00', currency: 'USD' },
      conversionMarkupRate: 1.4,
      conversionRate: { parsedValue: 1.36 },
      exchangeFee: { value: '0.35', currency: 'CAD' },
    };
    expect(await readOne({ foreign })).toMatchObject({
      original: { amount: '-10', currency: 'USD', rate: '1.4' },
      details: [{ name: 'Exchange fee', value: '0.35 CAD' }],
    });
    const back = await readOne({ foreign: { ...foreign, exchangeFee: undefined }, amount: { value: '-14' } });
    expect(back.original.amount).toBe('10');
    expect(back.details).toBeUndefined();
  });

  it('sends what is owed as minus, with the limit', async () => {
    expect((await read('2026-03')).balances).toEqual([
      {
        what: 'balances',
        period: '2026-03-15',
        currency: 'CAD',
        points: [{ date: '2026-03-15', amount: '-50.5', limit: '1000' }],
      },
    ]);
  });

  it('goes on where the bank cuts the list off, without a day in part or twice', async () => {
    answers = [
      {
        transactions: [activity({ date: '2026-03-03', referenceNumber: 'c' }), activity({ referenceNumber: 'b' })],
        truncated: true,
      },
      { transactions: [activity({ referenceNumber: 'b' }), activity({ referenceNumber: 'a' })], truncated: false },
    ];
    const { transactions, complete } = await read('2026-01');
    expect(transactions.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
    expect(complete).toBe(true);
    expect(api.getTransactions).toHaveBeenLastCalledWith('9', '2026-01-01', '2026-03-02');
  });

  it('says so when one day alone is more than the bank gives', async () => {
    answers = [{ transactions: [activity()], truncated: true }];
    expect((await read('2026-01')).complete).toBe(false);
  });

  it('reads rows that say little', async () => {
    api.getAccountDetails.mockResolvedValue({ balance: null });
    answers = [
      {
        transactions: [
          { date: '2026-03-02', amount: { value: '3' }, activityStatus: 'APPROVED', activityType: 'TRANS' },
          {
            date: '2026-03-03',
            amount: { value: '4' },
            activityStatus: 'APPROVED',
            description: 'Shop',
            merchant: { category: 'Shops' },
            foreign: { originalAmount: { value: '-3', currency: 'USD' }, conversionRate: 0, exchangeFee: { value: 1 } },
          },
          { amount: { value: '1' }, activityStatus: 'APPROVED' },
        ],
        truncated: false,
      },
    ];
    const { from, transactions, balances, skipped } = await read();
    expect(from).toBe('2013-01');
    expect(transactions.map(({ raw: _raw, id: _id, matchKeys: _keys, ...row }) => row)).toEqual([
      {
        idFrom: 'made',
        status: 'posted',
        date: '2026-03-03',
        kind: 'purchase',
        amount: { amount: '-4', currency: 'CAD' },
        original: { amount: '-3', currency: 'USD' },
        details: [{ name: 'Exchange fee', value: '1 CAD' }],
        description: 'Shop',
        bankCategory: { name: 'Shops' },
      },
      {
        idFrom: 'made',
        status: 'posted',
        date: '2026-03-02',
        kind: 'purchase',
        bankType: 'TRANS',
        amount: { amount: '-3', currency: 'CAD' },
        description: 'TRANS',
      },
    ]);
    expect(balances).toEqual([]);
    expect(skipped).toHaveLength(1);
  });

  it('reports a row without an amount, and reads the others', async () => {
    answers = [{ transactions: [activity(), activity({ amount: {} })], truncated: false }];
    const { transactions, skipped } = await read('2026-03');
    expect(transactions).toHaveLength(1);
    expect(skipped).toEqual([{ date: '2026-03-02', description: 'CAFE', reason: expect.any(String) }]);
  });

  describe('one load for every sink', () => {
    const DAY = '2026-03-02';
    const list = [
      // 1 AM Eastern on the 3rd is still the 2nd in Vancouver, so its local day is an earlier one
      activity({
        date: '2026-03-03',
        activityStatus: 'PENDING',
        referenceNumber: undefined,
        activityId: btoa('DT|2026-03-03T01:00:00-05:00'),
      }),
      activity({ date: '2026-03-02', referenceNumber: 'c' }),
      activity({ date: undefined, referenceNumber: 'no-day' }),
      activity({ date: '2026-03-01', referenceNumber: 'b' }),
      activity({ date: '2026-02-01', referenceNumber: 'a' }),
    ];
    beforeEach(() => {
      api.getTransactions.mockImplementation(async (_id, from) => ({
        transactions: list.filter(({ date }) => !date || date >= from),
        truncated: false,
      }));
    });

    it('gives the same rows as a load from that day', async () => {
      const wide = (await load({ from: DAY, everything: true })).rows(DAY);
      expect(wide).toEqual((await load({ from: DAY })).rows(DAY));
      expect(wide.settled.map(({ referenceNumber }) => referenceNumber)).toEqual(['no-day', 'c']);
      expect(wide).toMatchObject({ pending: [{ referenceNumber: undefined }], sourceDataComplete: true });
      expect(wide.metadata.settled).toBe(wide.settled);
    });

    it('asks once for each thing, and has the balance and the limit too', async () => {
      const reader = open();
      await reader.describe();
      const data = await reader.load({ from: DAY, everything: true }, { onProgress: () => {} });
      data.rows(DAY);
      await data.toFacts();
      expect([data.balance(), data.creditLimit()]).toEqual([50.5, 1000]);
      expect(api.getAccountDetails).toHaveBeenCalledTimes(1);
      expect(api.getTransactions).toHaveBeenCalledTimes(1);
    });

    it('starts before the account was opened when a sink asks for that', async () => {
      await load({ from: '2020-01-01', everything: true });
      expect(api.getTransactions).toHaveBeenLastCalledWith('9', '2020-01-01', '2026-03-31');
    });

    it('has the one part when the other could not be loaded', async () => {
      api.getTransactions.mockRejectedValueOnce(new Error('list down'));
      const withoutRows = await load({ from: DAY });
      expect(withoutRows.balance()).toBe(50.5);
      expect(() => withoutRows.rows(DAY)).toThrow('list down');
      await expect(withoutRows.toFacts(DAY)).rejects.toThrow('list down');

      api.getAccountDetails.mockRejectedValue(new Error('details down'));
      const withoutDetails = await load({ from: DAY });
      expect(withoutDetails.rows(DAY).settled).toHaveLength(2);
      expect(() => withoutDetails.balance()).toThrow('details down');
      expect(() => withoutDetails.creditLimit()).toThrow('details down');
    });
  });

  describe('suggestStartDate', () => {
    it('is the day the account was opened, when Rogers says so', async () => {
      await expect(source.suggestStartDate(api, '9')).resolves.toEqual({
        date: '2024-05-06',
        description: 'Account open date',
      });
      api.getAccountDetails.mockResolvedValueOnce({ openedDate: null });
      await expect(source.suggestStartDate(api, '9')).resolves.toBeNull();
      api.getAccountDetails.mockRejectedValueOnce(new Error('down'));
      await expect(source.suggestStartDate(api, '9')).resolves.toBeNull();
    });
  });
});
