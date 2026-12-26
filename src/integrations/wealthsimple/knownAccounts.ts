/**
 * The accounts Wealthsimple listed last, kept in memory.
 *
 * Transfer names need every account, also those that were never synced and so
 * are not in the stored list. Until the list is loaded, the stored one is used.
 */

import accountService from '../../services/common/accountService';

export interface KnownAccount {
  id: string;
  type?: string;
  nickname?: string;
  currency?: string;
  createdAt?: string;
}

let listed: KnownAccount[] = [];

export function rememberAccounts(accounts: KnownAccount[]): void {
  listed = accounts;
}

export function findKnownAccount(matches: (account: KnownAccount) => boolean): KnownAccount | undefined {
  const stored = () =>
    accountService
      .getAccounts('wealthsimple')
      .map((entry) => entry.wealthsimpleAccount as KnownAccount | undefined)
      .filter((account) => account !== undefined);
  return listed.find(matches) ?? stored().find(matches);
}
