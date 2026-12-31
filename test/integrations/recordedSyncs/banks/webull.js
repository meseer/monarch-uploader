import { createApi } from '../../../../src/integrations/webull/source/api';

const ID = '1000001234';
const at = (date) => Date.parse(`${date}T18:00:00Z`);
const order = (id, date, action, symbol) => ({
  id,
  items: [
    {
      id,
      orderType: 'LMT',
      action,
      status: 'Filled',
      ticker: {
        tickerId: `t-${symbol}`,
        symbol,
        name: `Example ${symbol}`,
        currencyCode: 'CAD',
        disExchangeCode: 'TSX',
      },
      totalQuantity: '10',
      filledQuantity: '10',
      avgFilledPrice: '20',
      filledAmount: '200',
      fee: '1',
      filledTime0: at(date),
      createTime0: at(date),
    },
  ],
});
const transfer = (transferId, date, amount, direction) => ({
  transferId,
  direction,
  type: 'EFT',
  status: 'COMPLETED',
  amount: String(amount),
  currency: 'CAD',
  createTime0: at(date),
  finishTime0: at(date),
});
/** 50 to a page, so the last ones are on another */
const orders = ({ index }) => [
  ...(index === 0 ? [] : [order('order-new', '2026-03-09', 'BUY', 'AAA')]),
  order('order-3', '2026-03-05', 'BUY', 'AAA'),
  ...Array.from({ length: 49 }, (_, n) => order(`order-2-${String(n).padStart(2, '0')}`, '2026-02-10', 'BUY', 'BBB')),
  order('order-1', '2026-01-20', 'SELL', 'CCC'),
];
const ASSETS = {
  capital: {
    currency: 'CAD',
    netLiquidationValue: '1500.5',
    totalMarketValue: '1300',
    totalCash: '200.5',
    currencyCapital: [
      { currency: 'CAD', totalCash: '100.5' },
      { currency: 'USD', totalCash: '70' },
    ],
  },
  positions: [
    {
      id: 'p-1',
      quantity: '10',
      currency: 'CAD',
      costPrice: '20',
      marketValue: '210',
      tickerType: 'EQUITY',
      ticker: { tickerId: 't-AAA', symbol: 'AAA', name: 'Example AAA', disExchangeCode: 'TSX' },
    },
  ],
};
const signer = { ['_rq']: () => 'made-up', encryptRequest: ({ headers }) => headers };
const auth = { getCredentials: () => ({ accessToken: 'made-up', deviceId: 'made-up', tradeToken: 'made-up' }) };

export default {
  id: 'webull',
  accountId: ID,
  createApi: (httpClient) => createApi(httpClient, auth, signer),
  describe({ path, body }) {
    const { lastId, direction, lastTransferId } = body ? JSON.parse(body) : {};
    return {
      what: [path.replace('/api/trading/v1/', ''), direction].filter(Boolean).join(' '),
      how: lastId && `after ${lastId}`,
      isNextPage: Boolean(lastId ?? lastTransferId),
    };
  },
  answer({ path, body }, day) {
    if (path.endsWith('/tradetab/display')) {
      return {
        accountList: [
          {
            secAccountId: '123456789012345678',
            accountNumber: ID,
            customerType: 'TFSA',
            accountType: 'CASH',
            status: 'audit_success',
          },
        ],
      };
    }
    if (path.endsWith('/assets/summary')) return ASSETS;
    if (path.endsWith('/order/list')) {
      const { lastId, pageSize } = JSON.parse(body);
      const all = orders(day);
      const start = lastId ? all.findIndex(({ id }) => id === lastId) + 1 : 0;
      return all.slice(start, start + pageSize);
    }
    if (path.endsWith('/funding/transfer/list')) {
      return JSON.parse(body).direction === 'INCOMING'
        ? [transfer('in-2', '2026-03-02', 500, 'INCOMING'), transfer('in-1', '2026-02-05', 400, 'INCOMING')]
        : [transfer('out-1', '2026-02-27', 50, 'OUTGOING')];
    }
    if (path.endsWith('/getStatementDate')) return [];
    if (path.endsWith('/listStatement')) return { data: [], pagination: { totalPage: 1 } };
    return undefined;
  },
};
