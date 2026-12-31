const PAGE = 10;
const row = (day, amountCents, description, type = 'DEBIT', over = {}) => ({
  id: `neo-${day}-${amountCents}`,
  description,
  type,
  status: 'CONFIRMED',
  amountCents,
  authorizationProcessedAt: `${day}T18:00:00Z`,
  completedAt: `${day}T20:00:00Z`,
  ...over,
});
/** More than a page, so that the later month is on another one */
const coffees = Array.from({ length: 8 }, (_, index) => row(`2026-02-${28 - index}`, 325 + index, 'Example Coffee'));
const listOn = ({ index }) => [
  ...(index === 0
    ? []
    : [
        row('2026-03-09', 750, 'Example Cinema', 'DEBIT', { status: 'PENDING' }),
        row('2026-03-08', 6000, 'Example Hotel'),
      ]),
  row('2026-03-05', 2000, 'Example Bakery'),
  row('2026-03-02', 15000, 'Payment received', 'CREDIT'),
  ...coffees,
  row('2026-02-10', 4210, 'Example Grocer'),
  row('2026-01-20', 10790, 'Example Garage'),
  row('2025-12-20', 990, 'Example Cafe'),
];

export default {
  id: 'neo',
  accountId: 'neo-card',
  describe({ body }) {
    const [{ operationName, variables }] = JSON.parse(body);
    const cursor = variables.input?.primaryCursor.cursor;
    return { what: operationName, how: cursor && `page ${cursor}`, isNextPage: Boolean(cursor) };
  },
  answer({ body }, day) {
    const [{ operationName, variables }] = JSON.parse(body);
    const start = Number(variables.input?.primaryCursor.cursor ?? 0);
    const rows = listOn(day);
    const answers = {
      NeoAccounts: {
        creditAccounts: [
          {
            id: 'neo-card',
            status: 'OPEN',
            card: { last4: '1234' },
            creditProduct: { brandName: 'Example Mastercard' },
          },
        ],
        savingsAccountsList: { results: [] },
      },
      NeoCreditBalance: { creditAccount: { balances: { totalCreditBalanceCents: day.index === 0 ? 2325 : 8325 } } },
      NeoCreditLimit: { creditAccount: { creditLimitCents: 500000 } },
      NeoCreditTransactions: {
        creditAccount: {
          creditAccountTransactions: {
            primaryCursor: { cursor: String(start + PAGE) },
            hasNextPage: start + PAGE < rows.length,
            results: rows.slice(start, start + PAGE),
          },
        },
      },
    };
    return [{ data: { user: answers[operationName] } }];
  },
};
