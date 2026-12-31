/**
 * Account Reads
 *
 * What the sync to Monarch takes from the institution. It comes from the data
 * that is held for all sinks, or, for institutions without an `AccountSource`
 * yet, from the hooks that ask the institution themselves (ADR-021).
 *
 * @module services/common/accountReads
 */

import type { AccountData, SourceRows } from '../../integrations/accountSource';
import type { IntegrationApi, PartialPositions, SyncCallbacks, SyncHooks } from '../../integrations/types';

export type LoadAccount = (from: string, callbacks: SyncCallbacks) => Promise<AccountData>;

type Positions = Record<string, unknown>[] | PartialPositions;

export interface AccountReads {
  rows(from: string, callbacks: SyncCallbacks): Promise<SourceRows>;
  balance(): Promise<number | null>;
  creditLimit(): Promise<number | null>;
  /** null when the institution has none to ask for */
  balanceHistory(from: string, callbacks: SyncCallbacks): Promise<Array<{ date: string; amount: number }> | null>;
  /** null when the institution has no list of them */
  positions(): Promise<Positions | null>;
}

export function readHeld(load: LoadAccount, hooks: SyncHooks, accountId: string): AccountReads {
  let data: AccountData | null = null;
  // The rows come first in a sync, and everything else comes with them
  const getData = (): AccountData => {
    if (!data) throw new Error('The account was not loaded');
    return data;
  };
  return {
    async rows(from, callbacks) {
      data = await load(from, callbacks);
      const rows = await data.rows(from);
      if (!hooks.prepareRows) return rows;
      const { readDetails = async () => null } = data;
      return hooks.prepareRows(rows, accountId, { ...callbacks, readDetails });
    },
    balance: async () => getData().balance(),
    creditLimit: async () => getData().creditLimit?.() ?? null,
    balanceHistory: async (from, callbacks) => (await getData().balanceHistory?.(from, callbacks)) ?? null,
    async positions() {
      const positions = (await getData().positions?.()) ?? null;
      return positions && hooks.preparePositions ? hooks.preparePositions(positions) : (positions as Positions | null);
    },
  };
}

export const readFromInstitution = (api: IntegrationApi, hooks: SyncHooks, accountId: string): AccountReads => ({
  rows: async (from, callbacks) => hooks.fetchTransactions!(api, accountId, from, callbacks),
  balance: async () => (await api.getBalance!(accountId)).currentBalance as number | null,
  creditLimit: async () => api.getCreditLimit!(accountId),
  balanceHistory: async (from, callbacks) =>
    (await hooks.fetchBalanceHistory?.(api, accountId, from, callbacks)) ?? null,
  positions: async () => (await hooks.fetchPositions?.(api, accountId)) ?? null,
});
