import { activity, addSession, ALL_SCOPES, order } from '../../questrade/helpers';

const PAGE = 5;
const ID = 'qt-account';
const row = (id, transactionDate, amount, over = {}) =>
  activity({
    transactionUuid: id,
    transactionUrl: `/v3/tx/${id}`,
    transactionDate,
    net: { currencyCode: 'CAD', amount },
    ...over,
  });
const trade = (id, date, action, symbol, amount) =>
  row(id, date, amount, {
    transactionType: 'Trades',
    action,
    symbol,
    description: `${action} ${symbol}`,
    quantity: 10,
    price: { currencyCode: 'CAD', amount: 20 },
  });
const DEPOSIT = { transactionType: 'Deposits', action: 'CON', symbol: '', description: 'Example deposit' };

/** Newest first, as Questrade has them. A trade gets here a day after its order. */
const listOn = ({ index }) => [
  ...(index === 0 ? [] : [row('div-3', '2026-03-09', 7), trade('trade-2', '2026-03-05', 'Buy', 'AAA', -201)]),
  row('dep-2', '2026-03-02', 500, DEPOSIT),
  row('fx-1', '2026-02-27', -100, {
    transactionType: 'FX conversion',
    action: 'FXT',
    symbol: '',
    description: 'Example conversion',
    net: { currencyCode: 'USD', amount: -100 },
  }),
  row('div-2', '2026-02-26', 6),
  trade('trade-1', '2026-02-10', 'Buy', 'BBB', -101),
  row('div-1', '2026-02-05', 5),
  row('dep-1', '2026-01-20', 1000, DEPOSIT),
];
const ordersOn = ({ index }) => [
  ...(index === 0 ? [] : [order({ orderUuid: 'order-3', updatedDateTime: '2026-03-10T15:00:00.000Z' })]),
  order({ orderUuid: 'order-2', updatedDateTime: '2026-03-05T15:00:00.000Z' }),
  order({
    orderUuid: 'order-1',
    updatedDateTime: '2026-02-10T15:00:00.000Z',
    security: { symbol: 'BBB', displayName: 'Example Shares', currency: 'CAD' },
  }),
];
const HISTORY = ['2026-01-15', '2026-02-02', '2026-02-27', '2026-03-05', '2026-03-06', '2026-03-09'];

export default {
  id: 'questrade',
  accountId: ID,
  setUp: () => addSession('all', { scope: ALL_SCOPES, expiresIn: 30 * 24 * 3600 }),
  describe({ path, query }) {
    const from = query.from ?? query['from-date']?.slice(0, 10) ?? (query.page && `page ${query.page}`);
    // Details are of one row each
    const isDetail = path.startsWith('/v3/tx/');
    return {
      what: isDetail ? path : path.replace(`/${ID}`, '').split('/').slice(2).join('/'),
      how: from,
      isNextPage: Boolean(query.page),
    };
  },
  answer({ path, query }, day) {
    if (path === '/v2/brokerage-accounts') {
      return [
        {
          key: ID,
          name: 'Example TFSA',
          number: '51000000',
          accountDetailType: 'TFSA',
          createdOn: '2026-01-15T00:00:00',
        },
      ];
    }
    if (path.endsWith('/historical-balance')) {
      return {
        data: HISTORY.filter((date) => date >= query.from && date < day.now.slice(0, 10)).map((date, index) => ({
          date,
          totalEquity: 1000 + index,
        })),
      };
    }
    if (path.endsWith('/balances')) {
      return {
        totalEquity: { combined: [{ currencyCode: 'CAD', amount: 1500 + day.index }] },
        cash: {
          perCurrency: [
            { currencyCode: 'CAD', amount: 100 },
            { currencyCode: 'USD', amount: 20 },
          ],
        },
      };
    }
    if (path === '/v1/orders') {
      const from = query['from-date'].slice(0, 10);
      return { data: ordersOn(day).filter(({ updatedDateTime }) => updatedDateTime >= from) };
    }
    if (path === '/v1/positions') {
      return {
        data: [
          {
            securityUuid: 'sec-aaa',
            openQuantity: 10,
            averagePrice: 20,
            marketValue: { currencyCode: 'CAD', amount: 210 },
            security: { symbol: 'AAA', displayName: 'Example Fund', currency: 'CAD' },
          },
        ],
      };
    }
    const rows = listOn(day);
    if (path.startsWith('/v3/tx/')) {
      const found = rows.find(({ transactionUrl }) => transactionUrl === path);
      return {
        ...found,
        settlementDate: found.transactionDate,
        ...(found.transactionType === 'Trades' ? { commission: -1 } : {}),
        ...(found.transactionUuid === 'fx-1'
          ? { fx: { baseCurrency: { currencyCode: 'CAD', amount: 140 }, averageRate: 1.4 } }
          : {}),
      };
    }
    const start = Number(query.page ?? 0) * PAGE;
    const next = `/v3/brokerage-accounts-transactions/${ID}/transactions?page=${start / PAGE + 1}`;
    return {
      data: rows.slice(start, start + PAGE),
      metadata: { nextLink: start + PAGE < rows.length ? next : null },
    };
  },
};
