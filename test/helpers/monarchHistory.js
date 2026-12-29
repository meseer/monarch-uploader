/** A made-up Monarch that answers what a migration asks */
export function createFakeMonarch(accounts) {
  const calls = [];
  const state = { isDown: false, failAfter: Infinity };
  const answer = async (operation, _query, { filters, offset = 0, limit = 100, id } = {}) => {
    calls.push({ operation, filters, offset });
    if (state.isDown || calls.length > state.failAfter) throw new Error('Monarch is down');
    if (operation === 'Common_GetHistoryAccounts') {
      return { accounts: accounts.map(({ rows: _rows, days: _days, ...account }) => account) };
    }
    if (operation === 'Common_GetBalanceHistory') {
      const { days } = accounts.find((account) => account.id === id);
      if (!days) throw new Error('No such field');
      return { snapshots: days };
    }
    const found = accounts
      .filter((account) => filters.accounts.includes(account.id))
      .flatMap((account) => account.rows.map((row) => ({ ...row, account: { id: account.id } })))
      .filter(({ date }) => date >= filters.startDate && date <= filters.endDate)
      .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
    return { allTransactions: { totalCount: found.length, results: found.slice(offset, offset + limit) } };
  };
  return { calls, state, answer };
}

export const monarchAccount = (over = {}) => ({
  id: 'm1',
  displayName: 'Everyday',
  mask: '6612',
  deactivatedAt: null,
  isHidden: false,
  hideFromList: false,
  includeInNetWorth: true,
  signedBalance: 100.5,
  type: { name: 'depository' },
  subtype: { name: 'checking' },
  institution: { name: 'Tangerine' },
  credential: null,
  rows: [],
  ...over,
});

export const monarchRow = (id, over = {}) => ({
  id,
  amount: -12.5,
  pending: false,
  date: '2026-03-02',
  hideFromReports: false,
  hiddenByAccount: false,
  plaidName: 'BISTRO 12',
  dataProviderDescription: null,
  notes: null,
  isRecurring: false,
  needsReview: false,
  isSplitTransaction: false,
  originalTransaction: null,
  attachments: [],
  goal: null,
  savingsGoalEvent: null,
  category: null,
  merchant: { id: 'b', name: 'Bistro' },
  tags: [],
  ownedByUser: null,
  ownershipOverriddenAt: null,
  ...over,
});
