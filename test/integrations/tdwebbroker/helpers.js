/** Invented fixtures for TD WebBroker tests. No value comes from a real account. */

export const CAD_NO = '12AB34S';
export const USD_NO = '12AB34U';

export const rawAccounts = (overrides = {}) => [
  {
    id: 'api-id-cad',
    groupId: 'g-1',
    number: CAD_NO,
    groupNumber: '12AB34',
    status: 'OPEN',
    type: { name: 'SDRSP', acctType: 'SDRSP' },
    nickName: 'Retirement',
    description: 'SDRSP',
    currency: 'CAD',
    ...overrides.cad,
  },
  {
    id: 'api-id-usd',
    groupId: 'g-1',
    number: USD_NO,
    groupNumber: '12AB34',
    status: 'OPEN',
    type: { name: 'SDRSP', acctType: 'SDRSP' },
    nickName: 'Retirement',
    description: 'SDRSP',
    currency: 'USD',
    ...overrides.usd,
  },
];

export const json = (body, status = 200) => ({
  status,
  responseText: typeof body === 'string' ? body : JSON.stringify(body),
  responseHeaders: '',
  response: null,
});

/** Route requests by URL substring; values may be functions of the request. */
export function routedClient(routes) {
  return {
    request: vi.fn(async (request) => {
      const key = Object.keys(routes).find((part) => request.url.includes(part));
      if (!key) throw new Error(`Unexpected request: ${request.url}`);
      const value = routes[key];
      return typeof value === 'function' ? value(request) : value;
    }),
  };
}

export const fxBody = {
  SRC: [
    { source: 'SRC', pair: { from: 'USD', to: 'CAD' }, rate: 1.25 },
    { source: 'SRC', pair: { from: 'CAD', to: 'USD' }, rate: 0.8 },
  ],
};

export const activity = (overrides = {}) => ({
  tradeDate: '2026-01-15T00:00:00-0500',
  settlementDate: '2026-01-16T00:00:00-0500',
  effectiveDate: '2026-01-15T00:00:00-0500',
  description: 'SAMPLE ROW',
  securityNumber: '',
  quantity: 0,
  netAmount: 100,
  action: 'TFR-IN',
  ...overrides,
});
