/**
 * Monarch as a Source
 * What the user made of an account there: categories, tags and notes. It is
 * loaded after the sync to Monarch, so that the new transactions are in it.
 */

import { getHistoryPage, type HistoryTransaction } from '../../api/monarchHistory';
import { getTodayLocal } from '../../core/utils';
import type { FactsReader } from '../../integrations/accountSource';
import type { AccountFacts, BankTransaction, SkippedRow } from '../../integrations/accountFacts';
import { describeMonarchAccounts, toBankAccount, type MonarchAccountFacts } from './monarchAccounts';
import { toMonarchRow } from './monarchRows';

const PAGE_SIZE = 100;

/** @param from - YYYY-MM */
export async function readTransactions(ids: string[], from: string): Promise<HistoryTransaction[]> {
  const today = getTodayLocal();
  const found = new Map<string, HistoryTransaction>();
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { results } = await getHistoryPage(ids, today, offset, PAGE_SIZE, `${from}-01`);
    results.forEach((transaction) => found.set(transaction.id, transaction));
    if (results.length < PAGE_SIZE) return [...found.values()];
  }
}

export function toMonarchFacts(account: MonarchAccountFacts, from: string, found: HistoryTransaction[]): AccountFacts {
  const transactions: BankTransaction[] = [];
  const skipped: SkippedRow[] = [];
  for (const transaction of found) {
    const read = toMonarchRow(transaction, account);
    if (read.row) transactions.push(read.row);
    if (read.skipped) skipped.push(read.skipped);
  }
  return { from, complete: true, transactions, balances: [], skipped };
}

/**
 * @returns null for one that is gone from Monarch
 * @throws When Monarch can't be reached
 */
export async function openMonarchAccount(monarchId: string): Promise<FactsReader | null> {
  const account = (await describeMonarchAccounts()).find(({ id }) => id === monarchId);
  if (!account) return null;
  return {
    describe: async () => toBankAccount(account),
    async load(start) {
      const found = await readTransactions([account.id], start.slice(0, 7));
      return {
        toFacts: async (from) =>
          toMonarchFacts(
            account,
            from.slice(0, 7),
            found.filter(({ date }) => date >= from),
          ),
      };
    },
  };
}
