/**
 * Wealthsimple as a source: loads an account once for all sinks
 *
 * @module integrations/wealthsimple/source/accountSource
 */

import { debugLog } from '../../../core/utils';
import accountService from '../../../services/common/accountService';
import { hold, loadOnce, type AccountSource, type Day } from '../../accountSource';
import { needsBalanceReconstruction } from '../accountTypes';
import { findKnownAccount, type KnownAccount } from '../knownAccounts';
import type { ConsolidatedAccountBase, DetailsRequest } from '../types';
import wealthsimpleApi from './api';
import { openBalanceHistory } from './balanceHistory';
import type { WealthsimpleClient } from './client';
import { getFirstSyncDate } from './dates';
import { loadDetails } from './details';
import { describeAccount, toFacts, type LoadedAccount } from './facts';
import { openFeed } from './feed';
import { fetchPositions } from './holdings';

/** The digits on the card are only in its summary */
async function findCardDigits(accountId: string): Promise<string | null> {
  try {
    const { currentCards } = await wealthsimpleApi.fetchCreditCardAccountSummary(accountId);
    return currentCards?.[0]?.cardNumberLast4Digits ?? null;
  } catch (error) {
    debugLog('[Wealthsimple] Card summary unavailable:', (error as Error).message);
    return null;
  }
}

async function loadAccount(api: WealthsimpleClient, account: KnownAccount, start: Day): Promise<LoadedAccount> {
  const { id, type } = account;
  const feed = openFeed(id);
  const [first, balance] = await Promise.all([hold(() => feed(start)), hold(() => api.getBalance(id))]);
  const loaded: LoadedAccount = {
    account,
    balance,
    // It can be needed from before the start: a balance is rebuilt from where the last one ended.
    // Without the days since the start there is nothing to go back from.
    async feed(from) {
      first();
      return feed(from);
    },
    positions: loadOnce(() => fetchPositions(id, type)),
  };
  if (type === 'CREDIT_CARD') loaded.creditLimit = await hold(() => api.getCreditLimit(id));
  if (!needsBalanceReconstruction(type)) {
    let history: ReturnType<typeof openBalanceHistory> | null = null;
    loaded.balanceHistory = async (from) => {
      const { currentBalance, currency } = balance();
      history ??= openBalanceHistory({ ...account, currency: account.currency ?? currency }, start);
      return history(from, currentBalance);
    };
  }
  return loaded;
}

const source: AccountSource<WealthsimpleClient> = {
  open(api, { accountId, displayName, known }) {
    const isIt = ({ id }: KnownAccount): boolean => id === accountId;
    /** An account that was closed is not listed any more */
    const findAccount = async (): Promise<Partial<KnownAccount>> =>
      findKnownAccount(isIt) ?? (await api.getAccounts()).find(isIt) ?? known;
    return {
      async describe() {
        const account = await findAccount();
        const last4 = account.type === 'CREDIT_CARD' ? await findCardDigits(accountId) : null;
        return describeAccount(account, accountId, displayName, last4);
      },

      async load(start, { onProgress }) {
        onProgress('Fetching transactions...');
        const account = { ...(await findAccount()), id: accountId };
        const loaded = await loadAccount(api, account, start);
        const { balance, creditLimit, balanceHistory, positions } = loaded;
        return {
          async rows(from) {
            const feed = await loaded.feed(from);
            // The feed is newest first. It does not say what is pending in one way for
            // all account types, so that is decided when transactions are processed.
            return { settled: [...feed].reverse(), pending: [], metadata: { feed } };
          },
          balance: () => balance().currentBalance,
          creditLimit,
          balanceHistory,
          positions,
          readDetails: async (request) => loadDetails(account, request as DetailsRequest),
          toFacts: async (from) => toFacts(loaded, from),
        };
      },
    };
  },

  /**
   * The day the account was opened. Only an account whose balances are rebuilt
   * from transactions asks about it, because the user can leave that out.
   */
  async suggestStartDate(_api, accountId) {
    const stored = accountService.getAccountData('wealthsimple', accountId) as ConsolidatedAccountBase | null;
    if (!stored) throw new Error('Account data not found');
    const { wealthsimpleAccount: account, uploadedTransactions = [] } = stored;
    return {
      date: getFirstSyncDate(account),
      description: 'Account opening date',
      confirmed: !needsBalanceReconstruction(account.type) || uploadedTransactions.length > 0,
    };
  },
};

export default source;
