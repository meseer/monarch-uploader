import source from '../../../src/integrations/webull/source/accountSource';
import { useSource } from '../../helpers/accountSource';
import { useBankDay, withoutRaw } from '../../helpers/bankFacts';
import { loadStatements, readStatements } from '../../../src/integrations/webull/source/statements';

vi.mock('../../../src/integrations/webull/source/statements', async (original) => ({
  ...(await original()),
  loadStatements: vi.fn(),
  readStatements: vi.fn(),
}));

const FILLED_AT = Date.parse('2026-05-10T19:00:00Z');
const order = (over = {}) => ({
  id: 'ord-1',
  status: 'Filled',
  action: 'BUY',
  orderType: 'LMT',
  filledQuantity: '5',
  avgFilledPrice: '20.00',
  filledAmount: '100.00',
  fee: '0.99',
  filledTime0: FILLED_AT,
  ticker: { tickerId: '913', symbol: 'FOO', name: 'Foo Inc', currencyCode: 'USD', disExchangeCode: 'NASDAQ' },
  ...over,
});
const statementRow = (over = {}) => ({
  kind: 'interest',
  action: 'INTEREST',
  referenceNumber: 'x',
  date: '2026-05-01',
  symbol: 'Interest',
  name: 'Credit Interest 202604',
  currency: 'CAD',
  quantity: 0,
  amount: 3.25,
  ...over,
});

const { read: readFacts, describeAccount } = useSource(source);

describe('Webull for Fistful', () => {
  useBankDay('2026-06-05T12:00:00');

  let statements;
  let api;
  beforeEach(() => {
    statements = { rows: [], invalid: [], checkpoints: [], isWhole: true };
    loadStatements.mockResolvedValue({ statements: [] });
    readStatements.mockImplementation(async () => statements);
    api = {
      getAccountsSummary: vi.fn(async () => [{ accountId: 'W1234', customerType: 'TFSA', accountType: 'CASH' }]),
      getOrders: vi.fn(async () => []),
      getFundingTransfers: vi.fn(async () => []),
      getAssetsSummary: vi.fn(async () => ({ capital: { netLiquidationValue: '1000.5' } })),
    };
  });
  const read = (from = '2026-05') => readFacts(api, 'W1234', from);

  it('describes the account', async () => {
    expect(await describeAccount(api, 'W1234', 'Webull TFSA')).toEqual({
      institution: 'webull',
      number: 'W1234',
      name: 'Webull TFSA',
      type: 'investment',
      bankType: 'TFSA, CASH',
      plan: 'tfsa',
      currency: 'CAD',
      last4: '1234',
    });
    expect(await describeAccount(api, 'W9', 'Old')).toEqual({
      institution: 'webull',
      number: 'W9',
      name: 'Old',
      type: 'investment',
      currency: 'CAD',
    });
  });

  it('reads whole months', async () => {
    expect(await read()).toMatchObject({ from: '2026-05', complete: true });
    expect(api.getOrders).toHaveBeenCalledWith('W1234', '2026-05-01');
  });

  it('reads trades in the currency of the security', async () => {
    api.getOrders.mockResolvedValue([
      order(),
      order({
        id: 'ord-2',
        action: 'SELL',
        fee: '0',
        orderType: '',
        avgFilledPrice: 'n/a',
        lmtPrice: null,
        ticker: { symbol: 'BAR' },
      }),
      order({ id: 'ord-3', status: 'Cancelled' }),
      order({ id: '' }),
    ]);
    const { transactions, skipped } = await read();
    const [bought, sold, ...others] = transactions.map(withoutRaw);
    expect(others).toEqual([]);
    expect(bought).toEqual({
      id: 'ord-1',
      idFrom: 'bank',
      status: 'posted',
      date: '2026-05-10',
      at: '2026-05-10T19:00:00.000Z',
      kind: 'buy',
      bankType: 'BUY: LMT',
      amount: { amount: '-100.99', currency: 'USD' },
      fees: [{ amount: '-0.99', currency: 'USD' }],
      description: 'BUY FOO',
      securities: [
        {
          security: { type: 'other', id: '913', symbol: 'FOO', name: 'Foo Inc', market: 'NASDAQ', currency: 'USD' },
          quantity: '5',
          price: { amount: '20', currency: 'USD' },
        },
      ],
    });
    expect(sold).toMatchObject({ kind: 'sell', bankType: 'SELL', amount: { amount: '100', currency: 'CAD' } });
    expect(sold).not.toHaveProperty('fees');
    expect(sold.securities).toEqual([{ security: { type: 'other', symbol: 'BAR', currency: 'CAD' }, quantity: '-5' }]);
    expect(skipped).toEqual([{ date: '2026-05-10', description: 'BUY FOO', reason: 'Order is missing an id.' }]);
  });

  it('takes a transfer from one list only, and the rest from the statements', async () => {
    const transfer = {
      transferId: 't1',
      direction: 'INCOMING',
      status: 'COMPLETED',
      amount: '500',
      finishTime0: FILLED_AT,
    };
    api.getFundingTransfers.mockResolvedValue([transfer]);
    const inStatement = { kind: 'transfer', action: 'DEPOSIT', name: 'Transfer In', symbol: 'Transfer In' };
    statements.rows = [
      statementRow(),
      statementRow({ ...inStatement, date: '2026-05-10', amount: 500 }),
      statementRow({ ...inStatement, amount: 0, quantity: 12, symbol: 'FOO INC' }),
    ];
    const { transactions } = await read();
    expect(transactions.map(withoutRaw)).toEqual([
      {
        id: 'wb-transfer-t1',
        idFrom: 'bank',
        status: 'posted',
        date: '2026-05-10',
        kind: 'transfer',
        bankType: 'DEPOSIT',
        amount: { amount: '500', currency: 'CAD' },
        description: 'Deposit',
      },
      {
        id: expect.stringMatching(/^made:/),
        idFrom: 'made',
        status: 'posted',
        date: '2026-05-01',
        kind: 'interest',
        bankType: 'INTEREST',
        amount: { amount: '3.25', currency: 'CAD' },
        description: 'Credit Interest 202604',
      },
      {
        id: expect.stringMatching(/^made:/),
        idFrom: 'made',
        status: 'posted',
        date: '2026-05-01',
        kind: 'transfer',
        bankType: 'DEPOSIT',
        description: 'Transfer In',
        securities: [{ security: { type: 'other', name: 'FOO INC', currency: 'CAD' }, quantity: '12' }],
      },
    ]);
  });

  it('leaves transfers for the next sync when their list is down', async () => {
    api.getFundingTransfers.mockRejectedValue(new Error('down'));
    statements.rows = [statementRow(), statementRow({ kind: 'transfer' })];
    const { complete, transactions } = await read();
    expect(complete).toBe(false);
    expect(transactions.map(({ kind }) => kind)).toEqual(['interest']);
  });

  it('is not whole without a statement', async () => {
    statements = {
      ...statements,
      isWhole: false,
      invalid: [{ description: 'Statement May', reasons: ['Bad.', 'Format.'] }],
    };
    expect(await read()).toMatchObject({
      complete: false,
      skipped: [{ description: 'Statement May', reason: 'Bad. Format.' }],
    });
  });

  it('gives the balances at the end of each statement, and of today', async () => {
    statements.checkpoints = [
      { date: '2026-04-30', amount: 1 },
      { date: '2026-05-31', amount: 900 },
    ];
    expect((await read()).balances.map(({ period, points }) => [period, points])).toEqual([
      ['2026-05', [{ date: '2026-05-31', amount: '900' }]],
      ['2026-06', [{ date: '2026-06-05', amount: '1000.5' }]],
    ]);
  });
});
