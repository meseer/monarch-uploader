/**
 * Account Source
 *
 * An institution as a sync sees it. The orchestrator loads an account from it
 * once, holds what came, and gives each sink its part (ADR-021).
 */

import type { AccountFacts, BankAccount } from '../services/fistfulUploads/bankFacts';
import type { InvalidSourceTransaction, SyncCallbacks } from './types';

/** A calendar day, YYYY-MM-DD */
export type Day = string;

/** The institution's own rows, oldest first. See `FetchTransactionsHook` for what each of these means. */
export interface SourceRows {
  settled: unknown[];
  pending: unknown[];
  metadata: Record<string, unknown>;
  sourceDataComplete?: boolean;
  invalid?: InvalidSourceTransaction[];
}

/** What to load. There is always one of the two. */
export interface LoadRange {
  /** From this day on */
  from?: Day;
  /** From the first day there is, or from `from` when that is earlier */
  everything?: boolean;
}

/**
 * One account as it was loaded. Nothing in here asks the institution for more.
 * Each part throws what went wrong when it could not be loaded, and leaves the others alone.
 */
export interface AccountData {
  /** The same rows as if only the days from this one on had been loaded */
  rows(from: Day): SourceRows;
  /** Today's balance, in the institution's own sign */
  balance(): number | null;
  /** null when there is none. Left out by institutions without credit limits. */
  creditLimit?(): number | null;
  /** The same in the shape that all institutions share. Without a day, all of it. */
  toFacts(from?: Day): Promise<AccountFacts>;
}

/** One account during one sync. It may keep what describing it needed, so that loading does not ask again. */
export interface AccountReader {
  describe(): Promise<BankAccount>;
  load(range: LoadRange, callbacks: SyncCallbacks): Promise<AccountData>;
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
  /** Suggest a start date for the first sync. See `SuggestStartDateHook`. */
  suggestStartDate?(
    api: Api,
    accountId: string,
  ): Promise<{ date: Day; description: string; confirmed?: boolean } | null>;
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
