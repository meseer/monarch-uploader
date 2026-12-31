const row = (transactionDate, amount, description, over = {}) => ({
  transactionDate,
  postingDate: transactionDate,
  amount,
  description,
  referenceNumber: `5549${transactionDate.replaceAll('-', '')}`,
  endingIn: '4201',
  cardHolderName: 'SAM MAPLE',
  ...over,
});
const BAKERY = row('2026-03-05', 20, 'EXAMPLE BAKERY TORONTO ON');
const STATEMENTS = {
  '2026-02-14': {
    balance: 150,
    rows: [row('2026-02-10', 42.1, 'EXAMPLE GROCER TORONTO ON'), row('2026-01-20', 107.9, 'EXAMPLE GARAGE TORONTO ON')],
  },
  '2026-01-14': { balance: 12, rows: [row('2026-01-05', 12, 'EXAMPLE CAFE TORONTO ON')] },
  '2025-12-14': { balance: 0, rows: [] },
};

export default {
  id: 'mbna',
  accountId: '00240000000',
  // Each statement is a thing of its own
  describe: ({ path }) => ({ what: path.replace('/waw/mbna/', '') }),
  answer({ path }, { index }) {
    if (path.endsWith('/accounts/summary')) {
      return [{ accountId: '00240000000', endingIn: '4201', cardName: 'Example Mastercard', primaryCardHolder: true }];
    }
    if (path.endsWith('/closingdatedropdown')) {
      return {
        closingDate: {
          mostRecentTransactions: 'Recent',
          ...Object.fromEntries(Object.keys(STATEMENTS).map((date) => [date, date])),
        },
      };
    }
    if (path.endsWith('/snapshot')) {
      const recent = [row('2026-03-02', -150, 'PAYMENT'), row('2026-02-27', 3.25, 'EXAMPLE PARKING TORONTO ON')];
      return {
        accountSnapshotBalances: { creditLimit: 5000 },
        accountBalances: { currentBalance: index === 0 ? 3.25 : 83.25, creditAvailable: 4900 },
        accountTransactions:
          index === 0
            ? { pendingTransactions: [{ ...BAKERY, referenceNumber: 'TEMP' }], recentTransactions: recent }
            : {
                pendingTransactions: [row('2026-03-09', 7.5, 'EXAMPLE CINEMA TORONTO ON', { referenceNumber: 'TEMP' })],
                recentTransactions: [row('2026-03-08', 60, 'EXAMPLE HOTEL TORONTO ON'), BAKERY, ...recent],
              },
      };
    }
    const [, date] = /closingdate\/(.+)$/.exec(path) ?? [];
    const { balance, rows } = STATEMENTS[date];
    return {
      statement: {
        statementBalance: balance,
        creditLimit: 5000,
        statementClosingDate: date,
        accountTransactions: rows,
      },
    };
  },
};
