/** Fake OIDC session entry, as the Questrade page keeps them. */
export function addSession(
  name,
  { scope = 'openid brokerage.accounts.read', expiresIn = 3600, token = `token-${name}` } = {},
) {
  sessionStorage.setItem(
    `oidc.user:https://login.questrade.com/:${name}`,
    JSON.stringify({
      access_token: token,
      scope,
      expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    }),
  );
}

export const ALL_SCOPES = [
  'brokerage.accounts.read',
  'brokerage.balances.all',
  'brokerage.account-transactions.read',
  'brokerage.orders.all',
  'brokerage.positions.read',
].join(' ');

export const order = (overrides = {}) => ({
  orderUuid: 'order-1',
  status: 'Executed',
  action: 'Buy',
  updatedDateTime: '2026-03-05T15:00:00.000Z',
  filledQuantity: 10,
  averageFilledPrice: 20,
  totalFees: 1,
  orderStatement: 'Buy 10 AAA at market',
  security: { symbol: 'AAA', displayName: 'Example Fund', currency: 'CAD' },
  ...overrides,
});

export const activity = (overrides = {}) => ({
  transactionUuid: 'tx-1',
  transactionUrl: '/v3/tx/1',
  transactionDate: '2026-03-04',
  transactionType: 'Dividends',
  action: 'DIV',
  symbol: 'BBB',
  description: 'Example dividend',
  net: { currencyCode: 'CAD', amount: 5 },
  ...overrides,
});
