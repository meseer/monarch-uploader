/**
 * Follow Monarch
 * What the user does in Monarch after an account was copied, such as a new
 * category or a closed account, reaches Fistful with the next sync.
 */

import { getHistoryPage, type HistoryTransaction } from '../../api/monarchHistory';
import { createTagger, fromHex } from '../../core/locking';
import { mapInParallel } from '../../core/parallel';
import { debugLog, getTodayLocal } from '../../core/utils';
import { balanceToday, type AccountFacts, type BankTransaction, type SkippedRow } from '../fistfulUploads/bankFacts';
import type { UploadKeys } from '../fistfulUploads/sealedRows';
import { sendAccount } from '../fistfulUploads/sendAccount';
import { getFirstMonth, getMigrated, getUploadKeys, storeMigrated } from '../fistfulUploads/uploadKeys';
import { describeMonarchAccounts, toBankAccount, type MonarchAccountFacts } from './monarchAccounts';
import { toMonarchRow } from './monarchRows';

const PAGE_SIZE = 100;

async function readTransactions(id: string, from: string): Promise<HistoryTransaction[]> {
  const today = getTodayLocal();
  const found = new Map<string, HistoryTransaction>();
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { results } = await getHistoryPage(id, today, offset, PAGE_SIZE, `${from}-01`);
    results.forEach((transaction) => found.set(transaction.id, transaction));
    if (results.length < PAGE_SIZE) return [...found.values()];
  }
}

async function readFacts(account: MonarchAccountFacts, from: string): Promise<AccountFacts> {
  const transactions: BankTransaction[] = [];
  const skipped: SkippedRow[] = [];
  for (const transaction of await readTransactions(account.id, from)) {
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
  await sendAccount(keys, toBankAccount(account), (from) => readFacts(account, from ?? getFirstMonth(monarchId)));
}

/** Once the account is there, only its own description, and a balance that no institution sends */
async function sendDescription(keys: UploadKeys, account: MonarchAccountFacts): Promise<void> {
  const balances = account.isHistoryOnly ? balanceToday(account.balance, undefined, account.currency) : [];
  const from = getTodayLocal().slice(0, 7);
  await sendAccount(keys, toBankAccount(account), async () => ({
    from,
    complete: false,
    transactions: [],
    balances,
    skipped: [],
  }));
}

/**
 * Send every migrated account that was renamed, closed, hidden or otherwise
 * changed in Monarch. Never throws.
 * @returns Whether something was sent, which the setup then has to keep
 */
export async function sendChangedAccounts(): Promise<boolean> {
  const keys = getUploadKeys();
  if (!keys || ![...getMigrated().values()].some(({ finished }) => finished)) return false;
  let isChanged = false;
  try {
    const tag = await createTagger(fromHex(keys.tagSecret));
    await mapInParallel(await describeMonarchAccounts(), async (account) => {
      if (!getMigrated().get(account.id)?.finished) return;
      const facts = await tag(
        JSON.stringify([toBankAccount(account), account.isHistoryOnly ? (account.balance ?? null) : null]),
      );
      if (getMigrated().get(account.id)?.facts === facts) return;
      try {
        await sendDescription(keys, account);
        const migrated = getMigrated().get(account.id);
        if (migrated) storeMigrated(account.id, { ...migrated, facts });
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
