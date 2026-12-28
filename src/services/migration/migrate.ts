/**
 * Migrate
 * Copies the history of accounts from Monarch to Fistful, page by page. It can
 * stop after every page and go on there later. What was copied twice counts once.
 */

import { FistfulRefusedError } from '../../api/fistfulSetup';
import { sendSyncStep } from '../../api/fistfulUploads';
import { getBalanceHistory, getHistoryPage, type HistoryPage } from '../../api/monarchHistory';
import { debugLog, getTodayLocal } from '../../core/utils';
import {
  balancesByMonth,
  balanceToday,
  toDecimal,
  type Balances,
  type BankTransaction,
  type SkippedRow,
} from '../fistfulUploads/bankFacts';
import { split } from '../fistfulUploads/sendAccount';
import { createSealer, type UploadKeys } from '../fistfulUploads/sealedRows';
import { MONARCH } from '../fistfulUploads/sendStep';
import { getMigrated, getUploadKeys, storeMigrated, type MigratedAccount } from '../fistfulUploads/uploadKeys';
import type { MonarchHistoryAccount } from './monarchAccounts';
import { toMonarchRow } from './monarchRows';

const PAGE_SIZE = 100;
const BALANCES_PER_STEP = 100;
const MOST_SKIPPED = 500;
/** How often the place is written down */
const PAGES_PER_SAVE = 10;
const RETRY_AFTER_MS = [1000, 3000];

export interface AccountProgress {
  account: MonarchHistoryAccount;
  copied: number;
  isFinished: boolean;
}

/** done, stopped by the user, which of the two did not answer, or Fistful takes nothing from here */
export type MigrationOutcome = 'done' | 'paused' | 'monarch' | 'fistful' | 'refused';

/** Waiting does not help with those */
const REFUSALS = ['key_changed', 'not_allowed', 'signed_out', 'version_retired'];

class MigrationProblem extends Error {
  constructor(
    readonly side: 'monarch' | 'fistful' | 'refused',
    cause: unknown,
  ) {
    super((cause as Error).message, { cause });
  }
}

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function askMonarch<T>(ask: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries += 1) {
    try {
      return await ask();
    } catch (error) {
      if (tries >= RETRY_AFTER_MS.length) throw new MigrationProblem('monarch', error);
      await wait(RETRY_AFTER_MS[tries]);
    }
  }
}

/** Where the next page starts: this many transactions after the newest one of a day */
interface Place {
  endDate: string;
  offset: number;
}

/**
 * Days are what a later page goes by, so that nothing is left out when the user
 * adds or deletes a transaction meanwhile.
 * @returns undefined after the last page
 */
function findNext({ results }: HistoryPage, { endDate, offset }: Place): Place | undefined {
  if (results.length < PAGE_SIZE) return undefined;
  const isNewestFirst = results.every(({ date }, index) => index === 0 || date <= results[index - 1].date);
  const last = results[results.length - 1].date;
  return isNewestFirst && last < endDate ? { endDate: last, offset: 0 } : { endDate, offset: offset + PAGE_SIZE };
}

/** Its balances are welcome, but no reason to stop */
async function readBalances({ id, balance, type, currency }: MonarchHistoryAccount): Promise<Balances[]> {
  try {
    const days = await getBalanceHistory(id);
    const months = balancesByMonth(
      days.map(({ date, signedBalance }) => ({ date, amount: toDecimal(signedBalance) })),
      currency,
    );
    if (months.length > 0) return months;
  } catch (error) {
    debugLog(`Could not read the balances of a Monarch account (${type}):`, error);
  }
  return balanceToday(balance, undefined, currency);
}

async function migrateAccount(
  keys: UploadKeys,
  account: MonarchHistoryAccount,
  signal: AbortSignal,
  onCopied: (copied: number) => void,
): Promise<'done' | 'paused'> {
  const { id, currency } = account;
  const before = getMigrated().get(id);
  const sync = crypto.randomUUID();
  const sealer = await createSealer(keys);
  const { envelope } = sealer;
  let part = 0;
  const send = (path: string, step: object): Promise<unknown> =>
    sendSyncStep(keys.household, path, { envelope, ...step }).catch((error) => {
      const isRefused = error instanceof FistfulRefusedError && REFUSALS.includes(error.type);
      throw new MigrationProblem(isRefused ? 'refused' : 'fistful', error);
    });
  const sendPart = (step: object): Promise<unknown> => send(`${sync}/parts/${(part += 1)}`, step);

  const sealed = await sealer.sealAccount({
    institution: MONARCH,
    number: id,
    name: account.name,
    heldAt: account.institution,
    type: account.type,
    currency,
    ...(account.last4 ? { last4: account.last4 } : {}),
  });
  await send(sync, { account: sealed });

  const seen = new Set<string>();
  const skipped: SkippedRow[] = [];
  const openTags: string[] = [];
  let { copied, attachments = 0 } = before ?? { copied: 0 };
  let rowCount = 0;
  let oldest = getTodayLocal();
  const save = (place: Place | undefined): void =>
    storeMigrated(id, {
      household: keys.household,
      total: account.transactions,
      copied,
      ...(attachments > 0 ? { attachments } : {}),
      ...(place ? { until: place.endDate } : { finished: getTodayLocal() }),
    });

  let place: Place | undefined = { endDate: before?.until ?? getTodayLocal(), offset: 0 };
  const load = ({ endDate, offset }: Place): Promise<HistoryPage> =>
    askMonarch(() => getHistoryPage(id, endDate, offset, PAGE_SIZE));
  let loading = load(place);
  try {
    for (let pages = 1; place; pages += 1) {
      const page = await loading;
      const next = findNext(page, place);
      if (next) {
        // The next one loads while this one is sent
        loading = load(next);
        loading.catch(() => undefined);
      }
      const rows: BankTransaction[] = [];
      for (const transaction of page.results) {
        if (seen.has(transaction.id)) continue;
        seen.add(transaction.id);
        const result = toMonarchRow(transaction, currency);
        if (result.skipped) skipped.push(result.skipped);
        if (!result.row) continue;
        rows.push(result.row);
        attachments += result.row.carried?.attachments ?? 0;
        if (result.row.date < oldest) oldest = result.row.date;
      }
      const sealedRows = await sealer.sealTransactions(sealed.tag, rows);
      for (const transactions of split(sealedRows, PAGE_SIZE)) await sendPart({ transactions });
      rowCount += sealedRows.length;
      openTags.push(...sealedRows.filter(({ status }) => status !== 'posted').map(({ tag }) => tag));
      // The day it went on from comes a second time
      copied = Math.min(copied + rows.length, account.transactions);
      onCopied(copied);
      place = next;
      if (place && (signal.aborted || pages % PAGES_PER_SAVE === 0)) save(place);
      if (place && signal.aborted) return 'paused';
    }
  } catch (error) {
    // Where it goes on the next time
    if (copied > 0) save(place);
    throw error;
  }

  const balances = await sealer.sealBalances(sealed.tag, await readBalances(account));
  for (const snapshots of split(balances, BALANCES_PER_STEP)) await sendPart({ snapshots });
  await send(`${sync}/finish`, {
    from: oldest.slice(0, 7),
    // One that went on in the middle does not know all that is pending
    complete: !before?.until,
    rows: rowCount,
    openTags,
    ...(skipped.length > 0
      ? {
          skippedFrom: skipped.map(({ date }) => (date ?? oldest).slice(0, 7)).sort()[0],
          report: { envelope, lock: await sealer.sealReport(sealed.tag, sync, skipped.slice(0, MOST_SKIPPED)) },
        }
      : {}),
  });
  save(undefined);
  onCopied(account.transactions);
  return 'done';
}

const isFinished = ({ id }: MonarchHistoryAccount): boolean => getMigrated().get(id)?.finished !== undefined;

/** How far each account is, as written down */
export const getProgress = (accounts: MonarchHistoryAccount[]): AccountProgress[] =>
  accounts.map((account) => ({
    account,
    copied: isFinished(account) ? account.transactions : (getMigrated().get(account.id)?.copied ?? 0),
    isFinished: isFinished(account),
  }));

/** What is to be copied is known from now on, also after the page was closed */
export function queueMigration(accounts: MonarchHistoryAccount[], household: string): void {
  const known = getMigrated();
  for (const { id, transactions } of accounts) {
    if (!known.has(id)) storeMigrated(id, { household, total: transactions, copied: 0 });
  }
}

/** Chosen, and not all copied yet */
export const getUnfinished = (): Map<string, MigratedAccount> =>
  new Map([...getMigrated()].filter(([, { finished }]) => !finished));

/**
 * Copy accounts one after the other. Never throws.
 * @param onProgress - After every page
 * @param saveProgress - Tells the user's other browsers, at the start, after every account and when it stops
 */
export async function migrate(
  accounts: MonarchHistoryAccount[],
  signal: AbortSignal,
  onProgress: (progress: AccountProgress[]) => void,
  saveProgress: () => Promise<unknown>,
): Promise<MigrationOutcome> {
  const progress = getProgress(accounts);
  const save = (): Promise<unknown> =>
    saveProgress().catch((error) => debugLog('Could not save how far the migration is:', error));
  try {
    await save();
    for (const one of progress) {
      if (one.isFinished) continue;
      if (signal.aborted) return 'paused';
      const keys = getUploadKeys();
      if (!keys) return 'refused';
      const outcome = await migrateAccount(keys, one.account, signal, (copied) => {
        one.copied = copied;
        onProgress(progress);
      });
      if (outcome === 'paused') return outcome;
      one.isFinished = true;
      onProgress(progress);
      await save();
    }
    return 'done';
  } catch (error) {
    debugLog('The migration stopped:', error);
    return error instanceof MigrationProblem ? error.side : 'fistful';
  } finally {
    await save();
  }
}
