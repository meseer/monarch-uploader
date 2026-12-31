/**
 * Account Reads
 *
 * What the sync to Monarch takes from the data that is held for all sinks
 * (ADR-021), with what only Monarch needs.
 *
 * @module services/common/accountReads
 */

import { hold, type AccountData, type SourceRows } from '../../integrations/accountSource';
import type { PartialPositions, SyncCallbacks, SyncHooks } from '../../integrations/types';

export type LoadAccount = (from: string, callbacks: SyncCallbacks) => Promise<AccountData>;

type Positions = Record<string, unknown>[] | PartialPositions;

export interface AccountReads {
  /** For an account without transactions. `rows` does it for the others. */
  load(from: string, callbacks: SyncCallbacks): Promise<void>;
  rows(from: string, callbacks: SyncCallbacks): Promise<SourceRows>;
  balance(): Promise<number | null>;
  creditLimit(): Promise<number | null>;
  /** null when the institution has none to ask for */
  balanceHistory(from: string, callbacks: SyncCallbacks): Promise<Array<{ date: string; amount: number }> | null>;
  /** null when the institution has no list of them */
  positions(): Promise<Positions | null>;
  /** What `AccountData.readDetails` gives; null when the institution has no more than its rows */
  readDetails(what: unknown): Promise<unknown>;
}

export function readHeld(load: LoadAccount, hooks: SyncHooks, accountId: string): AccountReads {
  // The rows come first in a sync, and everything else comes with them
  let getData = (): AccountData => {
    throw new Error('The account was not loaded');
  };
  const loadData = async (from: string, callbacks: SyncCallbacks): Promise<void> => {
    getData = await hold(() => load(from, callbacks));
  };
  const readDetails = async (what: unknown) => getData().readDetails?.(what) ?? null;
  return {
    load: loadData,
    async rows(from, callbacks) {
      await loadData(from, callbacks);
      const rows = await getData().rows(from);
      if (!hooks.prepareRows) return rows;
      return hooks.prepareRows(rows, accountId, { ...callbacks, readDetails });
    },
    balance: async () => getData().balance(),
    creditLimit: async () => getData().creditLimit?.() ?? null,
    async balanceHistory(fromDate, callbacks) {
      const { balance, balanceHistory, rows } = getData();
      if (balanceHistory) return balanceHistory(fromDate, callbacks);
      const currentBalance = hooks.rebuildBalances ? balance() : null;
      if (!hooks.rebuildBalances || currentBalance === null) return null;
      return hooks.rebuildBalances({ accountId, fromDate, currentBalance, readRows: async (from) => rows(from) });
    },
    async positions() {
      const positions = (await getData().positions?.()) ?? null;
      return positions && hooks.preparePositions ? hooks.preparePositions(positions) : (positions as Positions | null);
    },
    readDetails,
  };
}
