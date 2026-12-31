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
import type { IntegrationApi, SyncCallbacks, SyncHooks } from '../../integrations/types';

export type LoadAccount = (from: string, callbacks: SyncCallbacks) => Promise<AccountData>;

export interface AccountReads {
  rows(from: string, callbacks: SyncCallbacks): Promise<SourceRows>;
  balance(): Promise<number | null>;
  creditLimit(): Promise<number | null>;
  /** null when the institution has none to ask for */
  balanceHistory(from: string, callbacks: SyncCallbacks): Promise<Array<{ date: string; amount: number }> | null>;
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
      const rows = data.rows(from);
      return hooks.prepareRows ? hooks.prepareRows(rows, accountId) : rows;
    },
    balance: async () => getData().balance(),
    creditLimit: async () => getData().creditLimit?.() ?? null,
    balanceHistory: async (from, callbacks) => (await getData().balanceHistory?.(from, callbacks)) ?? null,
  };
}

export const readFromInstitution = (api: IntegrationApi, hooks: SyncHooks, accountId: string): AccountReads => ({
  rows: async (from, callbacks) => hooks.fetchTransactions!(api, accountId, from, callbacks),
  balance: async () => (await api.getBalance!(accountId)).currentBalance as number | null,
  creditLimit: async () => api.getCreditLimit!(accountId),
  balanceHistory: async (from, callbacks) =>
    (await hooks.fetchBalanceHistory?.(api, accountId, from, callbacks)) ?? null,
});
