import { activity, CAD_NO, fxBody, rawAccounts } from '../../tdwebbroker/helpers';

const at = (date) => `${date}T00:00:00-0500`;
const row = (date, action, netAmount, over = {}) =>
  activity({
    tradeDate: at(date),
    effectiveDate: at(date),
    settlementDate: at(date),
    action,
    netAmount,
    description: `SAMPLE ${action}`,
    ...over,
  });
const trade = (date, action, symbol, netAmount, number) =>
  row(date, action, netAmount, {
    symbol,
    securityNumber: `N-${symbol}`,
    quantity: 10,
    price: 20,
    commission: 9.99,
    description: `EXAMPLE ${symbol} ${number}`,
  });
const listOn = ({ index }, account) => {
  if (account !== 'api-id-cad') {
    return [row('2026-02-20', 'TFR-OUT', 0, { securityNumber: 'N-CCC', quantity: -5, description: 'EXAMPLE CCC' })];
  }
  return [
    ...(index === 0
      ? []
      : [
          row('2026-03-09', 'DIV', 7, { symbol: 'AAA', securityNumber: 'N-AAA' }),
          trade('2026-03-06', 'BUY', 'AAA', -209.99, 'AB-10002'),
        ]),
    row('2026-03-02', 'CONT', 500),
    row('2026-02-27', 'INT', 1.25),
    row('2026-02-20', 'TFR-IN', 0, { securityNumber: 'N-CCC', quantity: 5, description: 'EXAMPLE CCC' }),
    trade('2026-02-10', 'BUY', 'BBB', -109.99, 'AB-10001'),
    row('2026-01-20', 'CONT', 1000),
  ];
};
const order = (id, symbol, over = {}) => ({
  id,
  orderNumber: `AB-${id}`,
  quantity: 10,
  security: { symbol, displayTicker: symbol, market: 'TSX', description: `Example ${symbol}` },
  extendedTerms: { orderAction: 'BUY', orderType: 'LIMIT', limitPrice: 20, remainingQuantity: 10 },
  orderEstimate: { principalValue: 200, total: 209.99, commission: 9.99 },
  orderStatus: 'OPEN',
  details: { orderCurrency: 'CAD', totalFilledQuantity: 0 },
  ...over,
});
const orders = (date, ...list) => ({
  orderTerms: [
    {
      accountInfo: { accountId: 'api-id-cad', accountNumber: CAD_NO, currency: 'CAD' },
      orderSubmissionDate: at(date),
      order: list,
    },
  ],
});

export default {
  id: 'tdwebbroker',
  accountId: CAD_NO,
  describe({ path, body }) {
    const what = path.replace('/waw/brk/wb/services/rest/', '');
    if (!body) return { what };
    const { accountId, startDate, endDate } = JSON.parse(body);
    // TD has today's rows in a list of its own, which takes no dates
    return startDate
      ? { what: `${what} ${accountId}, dated`, how: `${startDate.slice(0, 10)} to ${endDate.slice(0, 10)}` }
      : { what: `${what} ${accountId}, recent` };
  },
  answer({ path, body }, day) {
    if (path.endsWith('/accountsV2')) return rawAccounts();
    if (path.endsWith('/fx/rates')) return fxBody;
    if (path.endsWith('/details')) {
      return {
        currency: 'CAD',
        additionalDetails: {
          HOLDINGS_BALANCES: {
            realTimeTotalMarketValue: 1500 + day.index,
            realTimeCashBalance: 100,
            realTimeSecurityMarketValue: 1400,
          },
        },
      };
    }
    if (path.endsWith('/positions')) {
      return {
        records: ['AAA', 'CCC'].map((symbol) => ({
          securityNumber: `N-${symbol}`,
          symbol: { tickerSymbol: symbol, market: 'TSX' },
          quantity: 10,
          averageCost: 20,
          marketValue: 210,
        })),
        accountDetails: { cashBalance: 100 },
      };
    }
    if (path.endsWith('/orders'))
      return day.index === 0
        ? orders('2026-03-06', order('10002', 'AAA'))
        : orders('2026-03-10', order('10003', 'DDD'));
    if (path.endsWith('/orders/historical'))
      return orders('2026-02-10', order('10001', 'BBB', { orderStatus: 'FILLED' }));
    if (path.endsWith('/chart-data')) {
      return {
        currency: 'CAD',
        startDate: at('2026-01-15'),
        balanceTrendChart: {
          DOLLAR_PORTFOLIO: ['2026-01-15', '2026-01-31', '2026-02-28', '2026-03-05', '2026-03-09']
            .filter((date) => date < day.now.slice(0, 10))
            .map((date, index) => ({
              date: at(date),
              marketValue: 1000 + index,
              endingMarketValue: 1000 + index,
              marketChange: index,
              netInvested: 1000,
            })),
        },
      };
    }
    const { accountId, startDate, endDate } = JSON.parse(body);
    const rows = listOn(day, accountId);
    return {
      records: startDate
        ? rows.filter(
            ({ tradeDate }) => tradeDate >= startDate.slice(0, 10) && tradeDate.slice(0, 10) <= endDate.slice(0, 10),
          )
        : rows.slice(0, 3),
    };
  },
};
