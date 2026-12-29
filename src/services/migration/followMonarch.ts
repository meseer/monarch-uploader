/**
 * Follow Monarch
 * What the user does in Monarch after an account was copied, such as a new
 * category or a closed account, reaches Fistful with the next sync.
 */

import { getHistoryPage, type HistoryTransaction } from '../../api/monarchHistory';
import { createTagger, fromHex } from '../../core/locking';
import { mapInParallel } from '../../core/parallel';
import { debugLog, getTodayLocal } from '../../core/utils';
import { type AccountFacts, type BankTransaction, type SkippedRow } from '../fistfulUploads/bankFacts';
import type { UploadKeys } from '../fistfulUploads/sealedRows';
import { sendAccount } from '../fistfulUploads/sendAccount';
import { getFirstMonth, getMigrated, getUploadKeys, storeMigrated } from '../fistfulUploads/uploadKeys';
import { readBalances } from './migrate';
import { readMonarchHoldings } from './monarchHoldings';
import { describeMonarchAccounts, toBankAccount, type MonarchAccountFacts } from './monarchAccounts';
import { toMonarchRow } from './monarchRows';

const PAGE_SIZE = 100;

/** What a sync looks at again, because it can still change: from the month of two weeks before this day */
function findFirstMonth(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date - 14)).toISOString().slice(0, 7);
}

async function readTransactions(ids: string[], from: string): Promise<HistoryTransaction[]> {
  const today = getTodayLocal();
  const found = new Map<string, HistoryTransaction>();
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { results } = await getHistoryPage(ids, today, offset, PAGE_SIZE, `${from}-01`);
    results.forEach((transaction) => found.set(transaction.id, transaction));
    if (results.length < PAGE_SIZE) return [...found.values()];
  }
}

function toFacts(account: MonarchAccountFacts, from: string, found: HistoryTransaction[]): AccountFacts {
  const transactions: BankTransaction[] = [];
  const skipped: SkippedRow[] = [];
  for (const transaction of found) {
    const read = toMonarchRow(transaction, account);
    if (read.row) transactions.push(read.row);
    if (read.skipped) skipped.push(read.skipped);
  }
  return { from, complete: true, transactions, balances: [], skipped };
}

/** An account that is only copied in part goes on in the migration */
export const isFollowed = (monarchId: string): boolean => {
  const migrated = getMigrated().get(monarchId);
  return !migrated || migrated.finished !== undefined;
};

/**
 * Send what the user made of an account's latest transactions in Monarch
 * @throws When Monarch or Fistful can't be reached
 */
export async function sendMonarchSide(keys: UploadKeys, monarchId: string): Promise<void> {
  const account = (await describeMonarchAccounts()).find(({ id }) => id === monarchId);
  if (!account) return;
  await sendAccount(keys, toBankAccount(account), async (asked) => {
    const from = asked ?? getFirstMonth(monarchId);
    return toFacts(account, from, await readTransactions([account.id], from));
  });
}

const toOpenFacts = (from: string): AccountFacts => ({
  from,
  complete: false,
  transactions: [],
  balances: [],
  skipped: [],
});

/** Once the account is there, only its own description. The institution sends the rest. */
async function sendDescription(keys: UploadKeys, account: MonarchAccountFacts): Promise<void> {
  const from = getTodayLocal().slice(0, 7);
  await sendAccount(keys, toBankAccount(account), async () => toOpenFacts(from));
}

/**
 * An account that only Monarch knows: its transactions, balances and holdings as well
 * @returns Whether that was all of it. The next sync sends it again otherwise.
 */
async function sendWhole(keys: UploadKeys, { account, from, found }: Recent): Promise<boolean> {
  const [balances, holdings] = await Promise.all([readBalances(account, `${from}-01`), readMonarchHoldings(account)]);
  await sendAccount(keys, toBankAccount(account), async (asked) => {
    // Something from before is still open there
    const isEarlier = asked !== undefined && asked < from;
    const first = isEarlier ? asked : from;
    const transactions = isEarlier ? await readTransactions([account.id], first) : found;
    return { ...toFacts(account, first, transactions), balances, holdings: holdings ?? undefined };
  });
  return holdings !== null;
}

/** What Monarch says about an account now. `found` is empty for one that this script syncs. */
interface Recent {
  account: MonarchAccountFacts;
  /** YYYY-MM */
  from: string;
  found: HistoryTransaction[];
}

/** One request for each hundred transactions, and not one for each account */
async function readRecent(accounts: MonarchAccountFacts[]): Promise<Recent[]> {
  const migrated = getMigrated();
  const all = accounts.map((account) => {
    const { followed, finished = getTodayLocal() } = migrated.get(account.id) ?? {};
    return { account, from: findFirstMonth(followed ?? finished) };
  });
  const foreign = all.filter(({ account }) => account.isOnlyInMonarch);
  if (foreign.length === 0) return all.map((one) => ({ ...one, found: [] }));
  const first = foreign.map(({ from }) => from).sort()[0];
  const ids = foreign.map(({ account }) => account.id);
  const found = await readTransactions(ids, first);
  return all.map((one) => ({
    ...one,
    found: found.filter((row) => row.account?.id === one.account.id && row.date >= `${one.from}-01`),
  }));
}

/** Stands for all of it, and says nothing about it */
const stampOf =
  (tag: (value: string) => Promise<string>) =>
  ({ account, from, found }: Recent, first = from): Promise<string> => {
    const rows = found.filter(({ date }) => date >= `${first}-01`).sort((a, b) => a.id.localeCompare(b.id));
    // The last part sends the accounts once more that were copied before their holdings were
    const own = [account.balance ?? null, first, rows, ...(account.type === 'investment' ? ['holdings'] : [])];
    return tag(JSON.stringify([toBankAccount(account), account.isOnlyInMonarch ? own : null]));
  };

/**
 * Send every migrated account that was renamed, closed, hidden or otherwise
 * changed in Monarch, and the new transactions of those that this script does
 * not sync. Never throws.
 * @returns Whether something was sent, which the setup then has to keep
 */
export async function sendChangedAccounts(): Promise<boolean> {
  const keys = getUploadKeys();
  const isFinished = (id: string): boolean => getMigrated().get(id)?.finished !== undefined;
  if (!keys || ![...getMigrated().keys()].some(isFinished)) return false;
  let isChanged = false;
  try {
    const stamp = stampOf(await createTagger(fromHex(keys.tagSecret)));
    const accounts = (await describeMonarchAccounts()).filter(({ id }) => isFinished(id));
    const followed = getTodayLocal();
    const nextFirst = findFirstMonth(followed);
    await mapInParallel(await readRecent(accounts), async (recent) => {
      const { account, from } = recent;
      const isSame = getMigrated().get(account.id)?.facts === (await stamp(recent));
      // A quiet account moves on as well, or every sync would read all of them from its month
      if (isSame && !(account.isOnlyInMonarch && from < nextFirst)) return;
      try {
        let isWhole = true;
        if (!isSame && account.isOnlyInMonarch) isWhole = await sendWhole(keys, recent);
        else if (!isSame) await sendDescription(keys, account);
        const migrated = getMigrated().get(account.id);
        if (!migrated) return;
        const facts = isWhole ? await stamp(recent, nextFirst) : undefined;
        storeMigrated(account.id, { ...migrated, facts, ...(account.isOnlyInMonarch ? { followed } : {}) });
        isChanged = true;
      } catch (error) {
        debugLog('Could not send what changed about an account in Monarch:', error);
      }
    });
  } catch (error) {
    debugLog('Could not read the accounts in Monarch:', error);
  }
  return isChanged;
}
