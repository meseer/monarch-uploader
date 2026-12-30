/** The API client the shared sync uses, on top of the Wealthsimple requests. */

import { readOnce } from '../../../core/readCache';
import type { IntegrationApi } from '../../types';
import { findKnownAccount, rememberAccounts, type KnownAccount } from '../knownAccounts';
import wealthsimpleApi from './api';
import { checkAuth } from './auth';

export interface WealthsimpleSourceAccount extends KnownAccount {
  accountId: string;
  displayName: string;
  [key: string]: unknown;
}

export interface WealthsimpleClient extends IntegrationApi {
  getAccounts(): Promise<WealthsimpleSourceAccount[]>;
  getAccountsSummary(): Promise<WealthsimpleSourceAccount[]>;
  /** Throws when signed out; a look at the cookie, not a request */
  checkConnection(): Promise<void>;
  getBalance(accountId: string): Promise<{ currentBalance: number; currency: string }>;
  getCreditLimit(accountId: string): Promise<number | null>;
}

export function createApi(): WealthsimpleClient {
  async function getAccounts(): Promise<WealthsimpleSourceAccount[]> {
    const accounts = await wealthsimpleApi.fetchNamedAccounts();
    rememberAccounts(accounts);
    return accounts.map((account) => ({
      ...account,
      accountId: account.id,
      displayName: account.nickname || account.id,
    }));
  }

  return {
    getAccounts,
    getAccountsSummary: getAccounts,

    async checkConnection() {
      if (!checkAuth().authenticated) throw new Error('Not signed in to Wealthsimple');
    },

    async getBalance(accountId) {
      return readOnce(`wealthsimple-balance:${accountId}`, async () => {
        const account = findKnownAccount(({ id }) => id === accountId);
        const { amount, currency } = await wealthsimpleApi.fetchAccountBalance(
          accountId,
          account?.type,
          account?.currency,
        );
        return { currentBalance: amount, currency };
      });
    },

    async getCreditLimit(accountId) {
      return (await wealthsimpleApi.fetchCreditCardAccountSummary(accountId)).creditLimit ?? null;
    },
  };
}
