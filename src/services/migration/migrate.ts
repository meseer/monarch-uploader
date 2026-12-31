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
  balanceToday,
  balancesByMonth,
  toDecimal,
  withoutGaps,
  type Balances,
  type BankTransaction,
  type SkippedRow,
} from '../../integrations/accountFacts';
import { split } from '../fistfulUploads/sendAccount';
import { createSealer, type Sealer, type UploadKeys } from '../fistfulUploads/sealedRows';
import { getMigrated, getUploadKeys, storeMigrated, type MigratedAccount } from '../fistfulUploads/uploadKeys';
import { readMonarchHoldings } from './monarchHoldings';
import { toBankAccount, type MonarchAccountFacts, type MonarchHistoryAccount } from './monarchAccounts';
import { toMonarchRow } from './monarchRows';

const PAGE_SIZE = 100;
const SNAPSHOTS_PER_STEP = 100;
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
  /** Reading what came to Monarch after an earlier run started */
  isNewer?: true;
}

const findLastDay = ({ results }: HistoryPage): string => results[results.length - 1].date;

/**
 * Days are what a later page goes by, so that nothing is left out when the user
 * adds or deletes a transaction meanwhile.
 * @returns undefined after the last page
 */
function findNext(page: HistoryPage, { endDate, offset, isNewer }: Place): Place | undefined {
  const { results } = page;
  if (results.length < PAGE_SIZE) return undefined;
  const isNewestFirst = results.every(({ date }, index) => index === 0 || date <= results[index - 1].date);
  const last = findLastDay(page);
  const next = isNewestFirst && last < endDate ? { endDate: last, offset: 0 } : { endDate, offset: offset + PAGE_SIZE };
  return isNewer ? { ...next, isNewer } : next;
}

/**
 * Its balances are welcome, but no reason to stop
 * @param from - The first day, YYYY-MM-DD
 */
export async function readBalances(
  { id, balance, type, currency }: MonarchAccountFacts,
  from = '',
): Promise<Balances[]> {
  let days: Awaited<ReturnType<typeof getBalanceHistory>> = [];
  try {
    days = await getBalanceHistory(id);
  } catch (error) {
    debugLog(`Could not read the balances of a Monarch account (${type}):`, error);
  }
  const since = days.filter(({ date }) => date >= from);
  // A month replaces the one in Fistful, so it is sent only with all of its days
  if (since.length === 0) return balanceToday(balance, undefined, currency);
  // The history can end yesterday, or have an earlier balance for today
  const now = { date: getTodayLocal(), amount: balance };
  return balancesByMonth(
    [...since.map(({ date, signedBalance }) => ({ date, amount: toDecimal(signedBalance) })), now],
    currency,
  );
}

/** One account on its way, from its newest transaction to its oldest */
class AccountCopy {
  private readonly id: string;
  private readonly sync = crypto.randomUUID();
  private readonly today = getTodayLocal();
  /** How far an earlier run got */
  private readonly before: MigratedAccount | undefined;
  private readonly seen = new Set<string>();
  private readonly skipped: SkippedRow[] = [];
  private readonly openTags: string[] = [];
  /** What was counted of each day, because the one it stops at comes again */
  private readonly days = new Map<string, { rows: number; files: number }>();
  private part = 0;
  private rowCount = 0;
  private oldest = this.today;
  private accountTag = '';
  copied: number;
  private files: number;

  constructor(
    private readonly keys: UploadKeys,
    private readonly sealer: Sealer,
    private readonly account: MonarchHistoryAccount,
  ) {
    this.id = account.id;
    this.before = getMigrated().get(account.id);
    this.copied = this.before?.copied ?? 0;
    this.files = this.before?.attachments ?? 0;
  }

  private async send(path: string, step: object): Promise<void> {
    try {
      await sendSyncStep(this.keys.household, path, { envelope: this.sealer.envelope, ...step });
    } catch (error) {
      const isRefused = error instanceof FistfulRefusedError && REFUSALS.includes(error.type);
      throw new MigrationProblem(isRefused ? 'refused' : 'fistful', error);
    }
  }

  private sendPart(step: object): Promise<void> {
    this.part += 1;
    return this.send(`${this.sync}/parts/${this.part}`, step);
  }

  private async start(): Promise<void> {
    const sealed = await this.sealer.sealAccount(toBankAccount(this.account));
    this.accountTag = sealed.tag;
    await this.send(this.sync, { account: sealed });
  }

  /** After a stop, first what came to Monarch meanwhile. Then on from where it stopped. */
  private findStart(): Place {
    const { until, started } = this.before ?? {};
    const isResumed = until !== undefined && started !== undefined && until < started;
    return { endDate: this.today, offset: 0, ...(isResumed ? { isNewer: true } : {}) };
  }

  private findNext(page: HistoryPage, place: Place): Place | undefined {
    const next = findNext(page, place);
    const { until, started } = this.before ?? {};
    if (!next || !place.isNewer || !until || !started || findLastDay(page) >= started) return next;
    return { endDate: until, offset: 0 };
  }

  private load({ endDate, offset }: Place): Promise<HistoryPage> {
    return askMonarch(() => getHistoryPage([this.id], endDate, offset, PAGE_SIZE));
  }

  /** The days between were counted in the earlier run */
  private count({ date, carried }: BankTransaction): void {
    const { until, started } = this.before ?? {};
    if (until && started && until < started && date > until && date <= started) return;
    const day = this.days.get(date) ?? { rows: 0, files: 0 };
    day.rows += 1;
    day.files += carried?.attachments ?? 0;
    this.days.set(date, day);
    this.copied = Math.min(this.copied + 1, this.account.transactions);
    this.files += carried?.attachments ?? 0;
  }

  private async sendPage({ results }: HistoryPage): Promise<void> {
    const rows: BankTransaction[] = [];
    for (const transaction of results) {
      if (this.seen.has(transaction.id)) continue;
      this.seen.add(transaction.id);
      const { row, skipped } = toMonarchRow(transaction, this.account);
      if (skipped) this.skipped.push(skipped);
      if (row) rows.push(row);
    }
    if (rows.length === 0) return;
    const sealed = await this.sealer.sealTransactions(this.accountTag, rows);
    // Long notes can make a page too big for one request
    for (const transactions of split(sealed, PAGE_SIZE)) await this.sendPart({ transactions });
    rows.forEach((row) => this.count(row));
    this.oldest = [this.oldest, ...rows.map(({ date }) => date)].sort()[0];
    this.rowCount += sealed.length;
    this.openTags.push(...sealed.filter(({ status }) => status !== 'posted').map(({ tag }) => tag));
  }

  /** Where it goes on the next time */
  private save(place: Place): void {
    // Not before all that is newer is there as well
    if (place.isNewer) return;
    const sentAgain = this.days.get(place.endDate) ?? { rows: 0, files: 0 };
    const files = this.files - sentAgain.files;
    const { finished, again, facts, followed } = this.before ?? {};
    storeMigrated(this.id, {
      // Meanwhile, the account goes on following Monarch
      ...(again ? withoutGaps({ finished, again, facts, followed }) : {}),
      household: this.keys.household,
      total: this.account.transactions,
      copied: Math.max(this.copied - sentAgain.rows, 0),
      started: this.today,
      until: place.endDate,
      ...(files > 0 ? { attachments: files } : {}),
    });
  }

  private async finish(isWhole: boolean): Promise<void> {
    const { skipped, oldest } = this;
    await this.send(`${this.sync}/finish`, {
      from: oldest.slice(0, 7),
      // One that went on in the middle does not know all that is pending
      complete: isWhole && !this.before?.until,
      rows: this.rowCount,
      openTags: this.openTags,
      ...(skipped.length > 0
        ? {
            skippedFrom: skipped.map(({ date }) => (date ?? oldest).slice(0, 7)).sort()[0],
            report: {
              envelope: this.sealer.envelope,
              lock: await this.sealer.sealReport(this.accountTag, this.sync, skipped.slice(0, MOST_SKIPPED)),
            },
          }
        : {}),
    });
  }

  /** The next run does not come by what was left out in this one */
  private async stop(place: Place): Promise<void> {
    this.save(place);
    if (this.skipped.length === 0) return;
    await this.finish(false).catch((error) => debugLog('Could not report what the migration left out:', error));
  }

  async run(signal: AbortSignal, onCopied: () => void): Promise<'done' | 'paused'> {
    await this.start();
    let place: Place | undefined = this.findStart();
    try {
      let loading = this.load(place);
      for (let pages = 1; place; pages += 1) {
        const page = await loading;
        const next = this.findNext(page, place);
        if (next) {
          // The next one loads while this one is sent
          loading = this.load(next);
          loading.catch(() => undefined);
        }
        await this.sendPage(page);
        onCopied();
        place = next;
        if (place && signal.aborted) {
          await this.stop(place);
          return 'paused';
        }
        if (place && pages % PAGES_PER_SAVE === 0) this.save(place);
      }
    } catch (error) {
      if (place && this.rowCount > 0) await this.stop(place);
      throw error;
    }
    const [balances, holdings] = await Promise.all([readBalances(this.account), readMonarchHoldings(this.account)]);
    const sealed = await this.sealer.sealSnapshots(this.accountTag, [...balances, ...(holdings ? [holdings] : [])]);
    for (const snapshots of split(sealed, SNAPSHOTS_PER_STEP)) await this.sendPart({ snapshots });
    await this.finish(true);
    storeMigrated(this.id, {
      household: this.keys.household,
      total: this.account.transactions,
      copied: this.account.transactions,
      finished: this.today,
      ...(this.files > 0 ? { attachments: this.files } : {}),
    });
    return 'done';
  }
}

const isWhole = ({ finished, again }: Partial<MigratedAccount> = {}): boolean => finished !== undefined && !again;
const isFinished = ({ id }: MonarchHistoryAccount): boolean => isWhole(getMigrated().get(id));

/** How far each account is, as written down */
export const getProgress = (accounts: MonarchHistoryAccount[]): AccountProgress[] =>
  accounts.map((account) => ({
    account,
    copied: isFinished(account) ? account.transactions : (getMigrated().get(account.id)?.copied ?? 0),
    isFinished: isFinished(account),
  }));

/**
 * What is to be copied is known from now on, also after the page was closed. An
 * account that was copied before is read from start to end once more.
 */
export function queueMigration(accounts: MonarchHistoryAccount[], household: string): void {
  const known = getMigrated();
  for (const { id, transactions } of accounts) {
    const before = known.get(id);
    if (before && !isWhole(before)) continue;
    const { finished, facts, followed } = before ?? {};
    const last = before ? withoutGaps({ finished, facts, followed, again: true as const }) : {};
    storeMigrated(id, { ...last, household, total: transactions, copied: 0 });
  }
}

/** Chosen, and not all copied yet */
export const getUnfinished = (): Map<string, MigratedAccount> =>
  new Map([...getMigrated()].filter(([, account]) => !isWhole(account)));

/** An account that is gone from Monarch can't be finished any more. What was copied before stays known. */
export function forgetGone(accounts: MonarchHistoryAccount[]): void {
  const known = new Set(accounts.map(({ id }) => id));
  for (const [id, { again, household, total, finished, facts, followed }] of getUnfinished()) {
    if (known.has(id)) continue;
    const before = { household, total, copied: total, ...withoutGaps({ finished, facts, followed }) };
    storeMigrated(id, again ? before : undefined);
  }
}

/**
 * Copy accounts one after the other. Never throws.
 * @param progress - From `getProgress`, and kept up to date
 * @param onProgress - After every page
 * @param saveProgress - Tells the user's other browsers, at the start, after every account and when it stops
 */
export async function migrate(
  progress: AccountProgress[],
  signal: AbortSignal,
  onProgress: () => void,
  saveProgress: () => Promise<unknown>,
): Promise<MigrationOutcome> {
  const save = (): Promise<unknown> =>
    saveProgress().catch((error) => debugLog('Could not save how far the migration is:', error));
  try {
    await save();
    for (const one of progress) {
      if (one.isFinished) continue;
      if (signal.aborted) return 'paused';
      const keys = getUploadKeys();
      if (!keys) return 'refused';
      const copy = new AccountCopy(keys, await createSealer(keys), one.account);
      const outcome = await copy.run(signal, () => {
        one.copied = copy.copied;
        onProgress();
      });
      if (outcome === 'paused') return outcome;
      one.isFinished = true;
      onProgress();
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
