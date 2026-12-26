/** Questrade responses for an account that is no longer listed (`gone`) next to one that is (`open`). */
const day = (n) => new Date(Date.now() - n * 86400000).toLocaleDateString('en-CA');
export const START = day(10);
const ok = (body) => ({ status: 200, responseText: JSON.stringify(body) });
const cad = (amount) => ok({ totalEquity: { combined: [{ currencyCode: 'CAD', amount }] } });
const withdrawal = {
  transactionUuid: 'w-1',
  transactionUrl: '/v3/details/w-1',
  transactionDate: day(2),
  transactionType: 'Withdrawals',
  action: 'CON',
  description: 'Transfer out',
  net: { currencyCode: 'CAD', amount: -100 },
};
const trade = {
  transactionUuid: 't-1',
  transactionUrl: '/v3/details/t-1',
  transactionDate: day(3),
  transactionType: 'Trades',
  action: 'Sell',
  symbol: 'AAA',
  quantity: -5,
  description: 'Example Fund',
  net: { currencyCode: 'CAD', amount: 100 },
};
const order = {
  orderUuid: 'o-1',
  status: 'Executed',
  action: 'Sell',
  updatedDateTime: `${day(3)}T18:00:00.000Z`,
  createdDateTime: `${day(3)}T18:00:00.000Z`,
  filledQuantity: 5,
  averageFilledPrice: 20,
  totalFees: 0,
  orderStatement: 'Sell 5 AAA',
  security: { symbol: 'AAA', displayName: 'Example Fund', currency: 'CAD' },
};
const base = {
  accounts: ok([{ key: 'open', name: 'Open', createdOn: '2020-01-01T00:00:00' }]),
  balances: cad(0),
  history: ok({
    data: [
      { date: day(4), totalEquity: 100 },
      { date: day(1), totalEquity: 0 },
    ],
  }),
  orders: ok({ data: [order] }),
  transactions: ok({ data: [withdrawal, trade], metadata: {} }),
  positions: ok({ data: [] }),
};
const e500 = { status: 500, responseText: '' };
const e404 = { status: 404, responseText: '' };
export const SCENARIOS = {
  'still answers with data': base,
  'answers, nothing left': {
    ...base,
    balances: ok({}),
    history: ok({ data: [] }),
    orders: ok({ data: [] }),
    transactions: ok({ data: [], metadata: {} }),
  },
  'history but no current balance': { ...base, balances: ok({}) },
  'balance request fails': { ...base, balances: e500 },
  'orders request fails': { ...base, orders: e500 },
  'activity request fails': { ...base, transactions: e500 },
  'positions request fails': { ...base, positions: e500 },
  'account is unknown (404)': {
    ...base,
    balances: e404,
    history: e404,
    orders: e404,
    transactions: e404,
    positions: e404,
  },
  'activity without an order list': { ...base, orders: ok({}) },
  'nothing listed at all': { ...base, accounts: ok([]) },
  'account list fails': { ...base, accounts: e500 },
};
/** Responses of the closed account; the open one always works */
export function respond(scenario, url) {
  const s = SCENARIOS[scenario];
  if (url.endsWith('/v2/brokerage-accounts')) return s.accounts;
  const src =
    url.includes('gone') || url.includes('/v3/details')
      ? s
      : { ...base, orders: ok({ data: [] }), transactions: ok({ data: [], metadata: {} }) };
  if (url.includes('/historical-balance')) return src.history;
  if (url.includes('/balances?')) return src.balances;
  if (url.includes('/v1/orders')) return src.orders;
  if (url.includes('/v1/positions')) return src.positions;
  if (url.includes('/v3/details/w-1')) return ok(withdrawal);
  if (url.includes('/v3/details/t-1')) return ok(trade);
  if (url.includes('/transactions')) return src.transactions;
  throw new Error(`unexpected ${url}`);
}
export const stored = () =>
  ['open', 'gone'].map((id) => ({
    questradeAccount: { id, key: id, nickname: id, name: id, createdOn: '2020-01-01T00:00:00' },
    monarchAccount: { id: `m-${id}`, displayName: id, isManual: true, manualInvestmentsTrackingMethod: 'holdings' },
    syncEnabled: true,
    lastSyncDate: START,
    uploadedTransactions: [],
    holdingsMappings: {},
    invertBalance: true,
    skipCategorization: true,
  }));
