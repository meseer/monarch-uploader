/**
 * Account Source
 *
 * An institution as a sync sees it. The orchestrator loads an account from it
 * once, holds what came, and gives each sink its part (ADR-021).
 */

import type { AccountFacts, BankAccount } from './accountFacts';
import type { InvalidSourceTransaction, MissingAccountsPrompt, SyncCallbacks } from './types';

/** A calendar day, YYYY-MM-DD */
export type Day = string;

/**
 * The institution's own rows.
 *
 * `settled` and `pending` MUST be **oldest first**, while most institutions list
 * the newest first. The orchestrator relies on the order for the references it
 * keeps of what was uploaded, and it is the order of the uploaded rows.
 */
export interface SourceRows {
  settled: unknown[];
  pending: unknown[];
  /** For the hooks of the integration's own Monarch sink */
  metadata: Record<string, unknown>;
  /**
   * Whether the rows cover all of the days. A source that goes on after a part
   * failed, such as one statement, MUST say `false`: a pending transaction that
   * is not in the rows counts as cancelled, and is deleted in Monarch. Left out
   * when loading is all or nothing.
   */
  sourceDataComplete?: boolean;
  /**
   * Rows that could not be read. They are not uploaded and do not count as
   * uploaded. The progress dialog lists them, and the next sync covers their
   * days again. Any of them makes the rows incomplete.
   */
  invalid?: InvalidSourceTransaction[];
}

/**
 * One account as it was loaded. Only what says so asks the institution for more.
 * Each part throws what went wrong when it could not be loaded, and leaves the others alone.
 */
export interface AccountData {
  /**
   * The same rows as if only the days from this one on had been loaded. It can take
   * another request to tell what a row is, which is then sent only once.
   */
  rows(from: Day): SourceRows | Promise<SourceRows>;
  /** Today's balance, in the institution's own sign */
  balance(): number | null;
  /** null when there is none. Left out by institutions without credit limits. */
  creditLimit?(): number | null;
  /**
   * The balance of every day from this one until today, oldest first, in the institution's own sign.
   *
   * For institutions that have to be asked for it separately, which can take many
   * requests. So it is loaded when it is needed, and what is held already is not asked for again.
   */
  balanceHistory?(from: Day, callbacks: SyncCallbacks): Promise<Array<{ date: Day; amount: number }>>;
  /** What the account holds today, in the institution's own shape. Loaded when it is needed, and once. */
  positions?(): Promise<unknown>;
  /**
   * What the institution tells of a row only when asked for it. Loaded when it is needed, and once.
   * Each institution says what it takes: a row, or several where it can be asked for them together.
   */
  readDetails?(what: unknown): Promise<unknown>;
  /** The same in the shape that all institutions share, from the 1st of a month on */
  toFacts(from: Day): Promise<AccountFacts>;
}

/** An account for sinks that take the shape that all institutions share */
export interface FactsReader {
  describe(): Promise<BankAccount>;
  load(from: Day, callbacks: SyncCallbacks): Promise<Pick<AccountData, 'toFacts'>>;
}

/** One account during one sync. It may keep what describing it needed, so that loading does not ask again. */
export interface AccountReader extends FactsReader {
  load(from: Day, callbacks: SyncCallbacks): Promise<AccountData>;
}

export interface AccountToRead {
  accountId: string;
  displayName: string;
  /** What the sync knows of the account, for one that is not listed any more */
  known: Record<string, unknown>;
}

export interface AccountSource<Api = never> {
  /** Asks for nothing yet */
  open(api: Api, account: AccountToRead): AccountReader;
  /**
   * Suggest a start date for the first sync. With `confirmed` the user is not
   * asked, and balance history is uploaded from that date.
   */
  suggestStartDate?(
    api: Api,
    accountId: string,
  ): Promise<{ date: Day; description: string; confirmed?: boolean } | null>;
  /**
   * Explain to the user why accounts may be missing. Receives the accounts listed now.
   *
   * Set it when an account missing from the list may or may not be closed. The
   * user is then asked before every upload (see services/common/missingAccounts.ts).
   */
  describeMissingAccounts?(api: Api, listed: Record<string, unknown>[]): Promise<MissingAccountsPrompt>;
}

/** Load one part. What went wrong is thrown when the part is needed. */
export async function hold<T>(load: () => Promise<T>): Promise<() => T> {
  try {
    const value = await load();
    return () => value;
  } catch (error) {
    return () => {
      throw error;
    };
  }
}

/** Load it the first time only. A failed load is not kept. */
export function loadOnce<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | null = null;
  return () => {
    loading ??= load().catch((error: unknown) => {
      loading = null;
      throw error;
    });
    return loading;
  };
}
