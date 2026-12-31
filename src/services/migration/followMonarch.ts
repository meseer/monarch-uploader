/**
 * Follow Monarch
 * What the user does in Monarch after an account was copied, such as a new
 * category or a closed account, reaches Fistful with the next sync.
 */

import type { HistoryTransaction } from '../../api/monarchHistory';
import { createTagger, fromHex } from '../../core/locking';
import { mapInParallel } from '../../core/parallel';
import { debugLog, getTodayLocal } from '../../core/utils';
import type { AccountFacts } from '../../integrations/accountFacts';
import type { UploadKeys } from '../fistfulUploads/sealedRows';
import { openSync } from '../fistfulUploads/sendAccount';
import { getMigrated, getUploadKeys, storeMigrated } from '../fistfulUploads/uploadKeys';
import { readBalances } from './migrate';
import { readMonarchHoldings } from './monarchHoldings';
import { describeMonarchAccounts, toBankAccount, type MonarchAccountFacts } from './monarchAccounts';
import { readTransactions, toMonarchFacts } from './monarchSource';

/** What a sync looks at again, because it can still change: from the month of two weeks before this day */
function findFirstMonth(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date - 14)).toISOString().slice(0, 7);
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
  const { send } = await openSync(keys, toBankAccount(account));
  await send(toOpenFacts(getTodayLocal().slice(0, 7)));
}

/**
 * An account that only Monarch knows: its transactions, balances and holdings as well
 * @returns Whether that was all of it. The next sync sends it again otherwise.
 */
async function sendWhole(keys: UploadKeys, { account, from, found }: Recent): Promise<boolean> {
  const { fetchFrom, send } = await openSync(keys, toBankAccount(account));
  // Something from before is still open there
  const isEarlier = fetchFrom !== undefined && fetchFrom < from;
  const first = isEarlier ? fetchFrom : from;
  const [balances, holdings, transactions] = await Promise.all([
    readBalances(account, `${from}-01`),
    readMonarchHoldings(account),
    isEarlier ? readTransactions([account.id], first) : found,
  ]);
  await send({ ...toMonarchFacts(account, first, transactions), balances, holdings: holdings ?? undefined });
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
