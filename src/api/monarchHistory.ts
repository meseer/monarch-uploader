/**
 * Monarch Money API: everything it knows about an account, to move it elsewhere.
 * Only reads.
 */

import { callMonarchGraphQL } from './monarch';

export interface HistoryAccount {
  id: string;
  displayName: string;
  mask: string | null;
  deactivatedAt: string | null;
  isHidden: boolean;
  hideFromList: boolean;
  includeInNetWorth: boolean;
  signedBalance: number | null;
  type: { name: string } | null;
  subtype: { name: string } | null;
  institution: { name: string } | null;
  credential: { institution: { name: string } | null } | null;
}

interface Named {
  id: string;
  name: string;
}

export interface HistoryTransaction {
  id: string;
  amount: number;
  pending: boolean;
  date: string;
  hideFromReports: boolean;
  hiddenByAccount: boolean;
  plaidName: string | null;
  dataProviderDescription: string | null;
  notes: string | null;
  isRecurring: boolean;
  needsReview: boolean;
  isSplitTransaction: boolean;
  /** Set on every part of a split */
  originalTransaction: { id: string } | null;
  attachments: Array<{ id: string }> | null;
  goal: Named | null;
  savingsGoalEvent: { goal: Named | null } | null;
  category: (Named & { icon: string | null; group: { name: string; type: string } | null }) | null;
  merchant: Named | null;
  tags: Array<Named & { color: string | null }> | null;
  ownedByUser: { displayName: string } | null;
  account: { id: string } | null;
  /** Only set when somebody chose whose it is */
  ownershipOverriddenAt: string | null;
}

export interface HistoryPage {
  totalCount: number;
  results: HistoryTransaction[];
}

/** Monarch wants a first day. It has nothing from before. */
const FIRST_DAY = '1970-01-01';

/** Every account, closed and hidden ones too */
export async function getHistoryAccounts(): Promise<HistoryAccount[]> {
  const { accounts } = await callMonarchGraphQL(
    'Common_GetHistoryAccounts',
    `query Common_GetHistoryAccounts {
  accounts {
    id
    displayName
    mask
    deactivatedAt
    isHidden
    hideFromList
    includeInNetWorth
    signedBalance
    type { name }
    subtype { name }
    institution { id name }
    credential { id institution { id name } }
  }
}`,
    {},
  );
  return accounts as HistoryAccount[];
}

const filterFor = (accounts: string[], endDate: string, startDate = FIRST_DAY): Record<string, unknown> => ({
  accounts,
  startDate,
  endDate,
  transactionVisibility: 'all_transactions',
});

/** How many transactions an account has, hidden ones too */
export async function countHistory(accountId: string, endDate: string): Promise<number> {
  const { allTransactions } = await callMonarchGraphQL(
    'Common_CountHistory',
    `query Common_CountHistory($filters: TransactionFilterInput) {
  allTransactions(filters: $filters) { totalCount }
}`,
    { filters: filterFor([accountId], endDate) },
  );
  return (allTransactions as { totalCount: number }).totalCount;
}

/** The newest transactions of these accounts first, hidden ones too */
export async function getHistoryPage(
  accounts: string[],
  endDate: string,
  offset: number,
  limit: number,
  startDate?: string,
): Promise<HistoryPage> {
  const { allTransactions } = await callMonarchGraphQL(
    'Common_GetHistoryPage',
    `query Common_GetHistoryPage($offset: Int, $limit: Int, $filters: TransactionFilterInput, $orderBy: TransactionOrdering) {
  allTransactions(filters: $filters) {
    totalCount
    results(offset: $offset, limit: $limit, orderBy: $orderBy) {
      id
      amount
      pending
      date
      hideFromReports
      hiddenByAccount
      plaidName
      dataProviderDescription
      notes
      isRecurring
      needsReview
      isSplitTransaction
      originalTransaction { id }
      attachments { id }
      goal { id name }
      savingsGoalEvent { id goal { id name } }
      category { id name icon group { id name type } }
      merchant { id name }
      tags { id name color }
      account { id }
      ownedByUser { id displayName }
      ownershipOverriddenAt
    }
  }
}`,
    { offset, limit, orderBy: 'date', filters: filterFor(accounts, endDate, startDate) },
  );
  return allTransactions as HistoryPage;
}

/** What the account held at the end of each day */
export async function getBalanceHistory(
  accountId: string,
): Promise<Array<{ date: string; signedBalance: number | null }>> {
  const { snapshots } = await callMonarchGraphQL(
    'Common_GetBalanceHistory',
    `query Common_GetBalanceHistory($id: UUID!) {
  snapshots: snapshotsForAccount(accountId: $id) { date signedBalance }
}`,
    { id: accountId },
  );
  return snapshots as Array<{ date: string; signedBalance: number | null }>;
}
