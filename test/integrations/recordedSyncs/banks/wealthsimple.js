import { setWealthsimpleAuthCookie } from '../../../helpers/wealthsimpleAuthCookie';
import { respond } from '../../wealthsimple/parityWorld';

const item = (id, day, fields) => ({
  accountId: 'acc',
  canonicalId: `canonical-${id}`,
  externalCanonicalId: id,
  amount: 10,
  amountSign: 'negative',
  currency: 'CAD',
  occurredAt: `${day}T18:00:00.000000+00:00`,
  status: null,
  unifiedStatus: 'COMPLETED',
  ...fields,
});
const card = (id, day, amount, spendMerchant, status = 'settled', over = {}) =>
  item(id, day, {
    type: 'CREDIT_CARD',
    subType: 'PURCHASE',
    amount,
    spendMerchant,
    status,
    unifiedStatus: null,
    ...over,
  });

const CARD = {
  type: 'CREDIT_CARD',
  creditLimit: 5000,
  balance: 60,
  createdAt: '2026-01-10T10:00:00Z',
  feedOn: (index) => [
    ...(index === 0
      ? [card('cc-bakery', '2026-03-05', 20, 'EXAMPLE BAKERY', 'authorized')]
      : [
          card('cc-cinema', '2026-03-09', 7.5, 'EXAMPLE CINEMA', 'authorized'),
          card('cc-hotel', '2026-03-08', 60, 'EXAMPLE HOTEL'),
          card('cc-bakery-0tk4', '2026-03-05', 20, 'EXAMPLE BAKERY'),
        ]),
    card('cc-paid', '2026-03-02', 150, null, 'settled', { subType: 'PAYMENT', amountSign: 'positive' }),
    card('cc-grocer', '2026-02-10', 42.1, 'EXAMPLE GROCER'),
    card('cc-garage', '2026-01-20', 107.9, 'EXAMPLE GARAGE'),
  ],
  activity: {
    'cc-hotel': { isForeign: true, originalAmount: 43, originalCurrency: 'usd', foreignExchangeRate: 1.3953 },
  },
};
const DAYS = ['2026-01-15', '2026-02-02', '2026-02-27', '2026-03-05', '2026-03-06', '2026-03-09', '2026-03-10'];
const history = DAYS.map((date, index) => [date, 1000 + index]);

const CASH = {
  type: 'CASH',
  balance: 999,
  createdAt: '2026-01-10T10:00:00Z',
  history,
  feedOn: (index) => [
    ...(index === 0
      ? []
      : [
          item('funding_intent-out', '2026-03-09', {
            type: 'WITHDRAWAL',
            subType: 'E_TRANSFER',
            eTransferName: 'Sam Maple',
          }),
        ]),
    item('interest-2', '2026-03-02', { type: 'INTEREST', amount: 1.5, amountSign: 'positive' }),
    item('funding_intent-in', '2026-02-10', {
      type: 'DEPOSIT',
      subType: 'E_TRANSFER',
      amount: 400,
      amountSign: 'positive',
      eTransferName: 'Kim Birch',
    }),
    item('interest-1', '2026-02-01', { type: 'INTEREST', amount: 1.25, amountSign: 'positive' }),
  ],
};
const INVESTMENT = {
  type: 'SELF_DIRECTED_TFSA',
  balance: 1000,
  createdAt: '2026-01-10T10:00:00Z',
  history,
  cash: { cad: 100, usd: 20 },
  positions: [
    {
      id: 'pos-aaa',
      quantity: '5',
      averagePrice: { amount: '20', currency: 'CAD' },
      totalValue: { amount: '110', currency: 'CAD' },
      security: {
        id: 'sec-aaa',
        currency: 'CAD',
        securityType: 'EQUITY',
        stock: { symbol: 'AAA', name: 'Example Corp', primaryExchange: 'TSX' },
      },
    },
  ],
  feedOn: (index) => [
    ...(index === 0
      ? []
      : [
          item('dividend-2', '2026-03-09', { type: 'DIVIDEND', assetSymbol: 'AAA', amount: 7, amountSign: 'positive' }),
        ]),
    item('order-buy', '2026-03-05', {
      type: 'DIY_BUY',
      subType: 'MARKET_ORDER',
      assetSymbol: 'AAA',
      assetQuantity: 5,
      amount: 11,
    }),
    item('dividend-1', '2026-02-10', { type: 'DIVIDEND', assetSymbol: 'AAA', amount: 5, amountSign: 'positive' }),
  ],
};

/** One account each: what is asked depends on its type */
const createBank = (scenario) => ({
  id: 'wealthsimple',
  accountId: 'acc',
  setUp: () => {
    Object.defineProperty(document, 'cookie', { writable: true, configurable: true, value: '' });
    setWealthsimpleAuthCookie({ expiresAt: '2026-12-31T00:00:00Z' });
  },
  describe({ body }) {
    const { operationName, variables } = JSON.parse(body);
    const { startDate, cursor, first: _first, ...rest } = variables;
    // Details are of one row each, balances and lists of the account
    const row = Object.entries(rest).find(
      ([name, value]) => /id$/i.test(name) && !/account|identity/i.test(name) && typeof value === 'string',
    );
    return {
      what: [operationName, row?.[1]].filter(Boolean).join(' '),
      how: startDate ?? variables.condition?.startDate,
      isNextPage: Boolean(cursor),
    };
  },
  answer({ body }, { index }) {
    const { operationName, variables } = JSON.parse(body);
    if (!respond[operationName]) return undefined;
    return { data: respond[operationName]({ ...scenario, feed: scenario.feedOn(index) }, variables) };
  },
});

export default {
  'wealthsimple-card': createBank(CARD),
  'wealthsimple-cash': createBank(CASH),
  'wealthsimple-investment': createBank(INVESTMENT),
};
