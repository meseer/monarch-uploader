import {
  processQuestradeTransaction,
  toActivityTransaction,
  toOrderTransactions,
  withoutOrderedTrades,
} from '../../../src/integrations/questrade/sinks/monarch/transactions';
import { activity, order } from './helpers';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn() }));

const processOrder = (overrides) => processQuestradeTransaction(toOrderTransactions([order(overrides)])[0]);
const processActivity = (row, details) =>
  processQuestradeTransaction(toActivityTransaction(activity(row), details && activity({ ...row, ...details })));

describe('orders', () => {
  it('keeps executed orders only, identified by order UUID', () => {
    const rows = toOrderTransactions([order(), order({ orderUuid: 'order-2', status: 'Cancelled' })]);
    expect(rows.map((row) => row.referenceNumber)).toEqual(['order-1']);
  });

  it('converts a buy to a positive amount with the fill in the notes', () => {
    expect(processOrder()).toMatchObject({
      date: '2026-03-05',
      merchant: 'Example Fund',
      originalStatement: 'Example Fund',
      amount: 200,
      referenceNumber: 'order-1',
      autoCategory: null,
      orderAction: 'Buy',
      tags: [],
      isPending: false,
      notes: 'Buy 10 AAA at market \nFilled 10 @ 20, fees: 1 CAD\nTotal: 200 CAD',
    });
  });

  it('converts a sell to a negative amount and tags a foreign currency', () => {
    expect(
      processOrder({ action: 'Sell', security: { symbol: 'AAA', displayName: 'Example', currency: 'USD' } }),
    ).toMatchObject({ amount: -200, tags: ['USD'] });
  });

  it('copes with missing fields', () => {
    const bare = { orderUuid: 'x', status: 'Executed' };
    expect(processQuestradeTransaction(toOrderTransactions([bare])[0])).toMatchObject({
      date: '',
      merchant: 'Unknown Security',
      amount: 0,
      orderAction: 'Unknown',
      tags: [],
    });
  });
});

describe('activity', () => {
  it('uses the rule category and the net amount', () => {
    expect(processActivity({ net: { currencyCode: 'USD', amount: -5.5 } })).toMatchObject({
      date: '2026-03-04',
      merchant: 'BBB',
      amount: -5.5,
      referenceNumber: 'tx-1',
      orderAction: null,
      tags: ['USD'],
      autoCategory: 'Dividends & Capital Gains',
      originalStatement: 'Dividends:DIV:BBB',
    });
  });

  it('uses the CAD side of a currency conversion and tags the other currency', () => {
    expect(
      processActivity(
        { transactionType: 'FX conversion', action: 'FXT', symbol: '', net: { currencyCode: 'USD', amount: 100 } },
        { fx: { baseCurrency: { currencyCode: 'CAD', amount: -140 }, averageRate: 1.4 } },
      ),
    ).toMatchObject({ amount: -140, tags: ['USD'], merchant: 'USD', autoCategory: 'Buy' });
  });
});

describe('withoutOrderedTrades', () => {
  const trade = (overrides) =>
    activity({ transactionType: 'Trades', action: 'Buy', symbol: 'aaa', transactionDate: '2026-03-05', ...overrides });

  it('drops trades an executed order covers, matching symbol, day and action', () => {
    const rows = [
      trade(),
      trade({ transactionUuid: 'other-day', transactionDate: '2026-03-06' }),
      trade({ transactionUuid: 'other-action', action: 'Sell' }),
      trade({ transactionUuid: 'no-symbol', symbol: ' ' }),
      trade({ transactionUuid: 'dividend', transactionType: 'Dividends' }),
    ];
    expect(withoutOrderedTrades(rows, [order()]).map((row) => row.transactionUuid)).toEqual([
      'other-day',
      'other-action',
      'no-symbol',
      'dividend',
    ]);
  });

  it('keeps trades whose order was not executed', () => {
    expect(withoutOrderedTrades([trade()], [order({ status: 'Cancelled' })])).toHaveLength(1);
  });
});
