const SESSION_ID = 's1d-example';
const row = (day, amount, merchantName, over = {}) => ({
  accountId: SESSION_ID,
  transactionId: `changes-every-time-${day}`,
  pcbTransactionNumber: `pcb-${day}-${amount}`,
  authorizationCode: `A${day.slice(5).replace('-', '')}`,
  authorizedTimestamp: `${day}T18:00:00Z`,
  transactionTimestamp: `${day}T18:00:00Z`,
  postedDate: day,
  debitCredit: amount < 0 ? 'CREDIT' : 'DEBIT',
  currencyCode: 'CAD',
  merchantName,
  description: merchantName,
  merchantCategoryGroupCode: 'GROC',
  merchantCategoryGroupLabel: 'Groceries',
  signedFinalAmount: Math.abs(amount),
  ...over,
});
const waiting = (...args) => {
  const { pcbTransactionNumber: _none, postedDate: _day, ...rest } = row(...args);
  return { ...rest, authorizedTransactionStatus: 'APPROVED' };
};
const coffees = Array.from({ length: 18 }, (_, index) =>
  row(`2026-02-${String(28 - index).padStart(2, '0')}`, 3 + index / 10, 'EXAMPLE COFFEE'),
);
const listOn = ({ index }) => [
  ...(index === 0 ? [] : [row('2026-03-08', 60, 'EXAMPLE HOTEL'), row('2026-03-05', 20, 'EXAMPLE BAKERY')]),
  row('2026-03-02', -150, 'PAYMENT RECEIVED'),
  ...coffees,
  row('2026-02-05', 42.1, 'EXAMPLE GROCER'),
  row('2026-02-01', 9.9, 'EXAMPLE CAFE'),
  row('2026-01-20', 107.9, 'EXAMPLE GARAGE'),
  row('2025-12-20', 9.9, 'EXAMPLE CAFE'),
];

export default {
  id: 'pcfinancial',
  accountId: '400000000000',
  setUp() {
    window.sessionStorage.setItem(
      'CREDENTIALS',
      JSON.stringify({ access_token: 'made-up', x_pcf_csrf_token: 'made-up' }),
    );
  },
  describe: ({ path, query }) => ({
    what: path.split('/').at(-1),
    how: query.offset && `from row ${query.offset}`,
    isNextPage: Number(query.offset ?? 0) > 0,
  }),
  answer({ path, query }, day) {
    if (path.endsWith('/config')) return { accountConfigurationList: [{ accountId: SESSION_ID }] };
    if (path.endsWith('/cards')) return { cards: [] };
    if (path.endsWith('/details')) {
      return {
        accountId: SESSION_ID,
        ledgerAccountNumber: '400000000000',
        productType: 'CREDIT-CARD',
        productCode: 'EX',
        maskedCardNumber: '5570',
        dateOpened: '2026-01-10',
        balance: day.index === 0 ? 3.25 : 83.25,
        currency: 'CAD',
        creditLimit: 5000,
      };
    }
    if (path.endsWith('/authorized-transactions')) {
      return {
        data: [
          day.index === 0 ? waiting('2026-03-05', 20, 'EXAMPLE BAKERY') : waiting('2026-03-09', 7.5, 'EXAMPLE CINEMA'),
        ],
      };
    }
    const rows = listOn(day);
    const start = Number(query.offset);
    return {
      transactions: rows.slice(start, start + Number(query.limit)),
      pagination: { totalCount: rows.length, freezeMarker: 'frozen' },
    };
  },
};
