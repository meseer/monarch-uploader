/**
 * Wealthsimple sync hooks: the Wealthsimple side of the generic sync orchestrator.
 *
 * @module integrations/wealthsimple/sinks/monarch/syncHooks
 */

import { formatDate, getLookbackForInstitution, getTodayLocal } from '../../../../core/utils';
import { readOnce } from '../../../../core/readCache';
import accountService from '../../../../services/common/accountService';
import type { IntegrationApi, SyncHooks } from '../../../types';
import { needsBalanceReconstruction } from '../../accountTypes';
import wealthsimpleApi from '../../source/api';
import type { WealthsimpleClient } from '../../source/client';
import type { ConsolidatedAccountBase } from '../../types';
import {
  buildBalancesFromCheckpoint,
  buildDailyBalances,
  getFirstSyncDate,
  getOpeningDate,
  loadBalanceHistory,
  pickCheckpoint,
  type BalancePoint,
} from './balance';
import { fetchPositions, holdingsHooks } from './holdings';
import { isAlreadyUploaded } from './transactionIdMatching';
import { getTransactionId } from './transactionRules';
import type { WealthsimpleTransaction } from './transactionRulesHelpers';
import { fetchAndProcessTransactions } from './transactions';
import {
  filterSyncableTransactions,
  processCreditCardTransaction,
  type ProcessedTransaction,
} from './transactionsHelpers';
import { reconcileWealthsimpleFetchedPending } from './transactionsReconciliation';

/** The ID in notes and in Monarch's `Id` column; pending reconciliation reads it back */
const toMonarchId = (id: string): string => `ws-tx:${id}`;

/** A new transaction on its way through the orchestrator; `raw` is processed in `enrichTransactions` */
interface FetchedTransaction {
  id: string;
  raw: WealthsimpleTransaction;
}

/** The stored account. Mapping it, which comes first, saved or updated it. */
function getStoredAccount(accountId: string): ConsolidatedAccountBase {
  const account = accountService.getAccountData('wealthsimple', accountId) as ConsolidatedAccountBase | null;
  if (!account) throw new Error('Account data not found');
  return account;
}

const hasUploads = (account: ConsolidatedAccountBase): boolean => (account.uploadedTransactions?.length ?? 0) > 0;

/** A processed transaction with the field names of the orchestrator */
function toUploadedTransaction(tx: ProcessedTransaction): Record<string, unknown> {
  return {
    id: tx.id,
    date: tx.date,
    merchant: tx.merchant,
    originalStatement: tx.originalMerchant,
    amount: tx.amount,
    resolvedMonarchCategory: tx.resolvedMonarchCategory,
    isPending: tx.isPending === true || tx.status === 'authorized',
    txHashId: toMonarchId(tx.id),
    tags: tx.foreignCurrency ? [tx.foreignCurrency] : [],
    memo: tx.notes,
    technicalDetails: tx.technicalDetails,
  };
}

/**
 * The activity feed since `fromDate`, newest first. The transactions and the
 * rebuilt balances both need it, so one that goes back far enough is reused.
 */
async function loadFeed(accountId: string, fromDate: string): Promise<WealthsimpleTransaction[]> {
  const { since, feed } = await readOnce(
    `wealthsimple-feed:${accountId}`,
    async () => ({
      since: fromDate,
      feed: (await wealthsimpleApi.fetchTransactions(accountId, fromDate)) as unknown as WealthsimpleTransaction[],
    }),
    (earlier) => earlier.since <= fromDate,
  );
  if (since === fromDate) return feed;
  return feed.filter(({ occurredAt }) => formatDate(new Date(occurredAt as string)) >= fromDate);
}

/** Dates and signed amounts of a credit card's or line of credit's transactions */
async function loadAmounts(account: ConsolidatedAccountBase, fromDate: string): Promise<BalancePoint[]> {
  const transactions = await loadFeed(account.wealthsimpleAccount.id, fromDate);
  return filterSyncableTransactions(transactions, account.includePendingTransactions !== false).map((transaction) =>
    processCreditCardTransaction(transaction),
  );
}

/** Rebuild the balances of an account that has no history at Wealthsimple */
async function rebuildBalances(
  account: ConsolidatedAccountBase,
  fromDate: string,
  currentBalance: number,
): Promise<BalancePoint[]> {
  const today = getTodayLocal();
  const { balanceCheckpoint: checkpoint } = account;
  const isFirstSync = !account.lastSyncDate && !hasUploads(account);
  if (!isFirstSync) {
    if (!checkpoint) return [{ date: today, amount: currentBalance }];
    return buildBalancesFromCheckpoint(await loadAmounts(account, checkpoint.date), checkpoint, today, currentBalance);
  }

  const beforeToday = buildDailyBalances(await loadAmounts(account, fromDate), fromDate, today).slice(0, -1);
  return [...beforeToday, { date: today, amount: currentBalance }];
}

const syncHooks: SyncHooks = {
  async fetchTransactions(_api: IntegrationApi, accountId: string, fromDate: string) {
    const feed = await loadFeed(accountId, fromDate);
    // The feed is newest first. It does not say what is pending in one way for
    // all account types, so that is decided when transactions are processed.
    return { settled: [...feed].reverse(), pending: [], metadata: { feed } };
  },

  processTransactions: (transactions: unknown[]) => ({
    settled: (transactions as WealthsimpleTransaction[]).map((raw): FetchedTransaction => ({
      id: getTransactionId(raw),
      raw,
    })),
    pending: [],
  }),

  isUploadedId: isAlreadyUploaded,
  getSettledRefId: (tx) => String(tx.id || ''),
  getPendingRefId: (tx) => String(tx.id || ''),

  /** Details and categories, by the rules of the account's type */
  async enrichTransactions(_api, accountId, transactions, { onProgress }) {
    const fetched = transactions as unknown as FetchedTransaction[];
    const processed = await fetchAndProcessTransactions(getStoredAccount(accountId), '', '', {
      rawTransactions: fetched.map(({ raw }) => raw),
      onProgress,
    });
    const position = new Map(fetched.map(({ id }, index) => [id, index]));
    return processed.sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0)).map(toUploadedTransaction);
  },

  // `enrichTransactions` already resolved them
  resolveCategories: async (transactions) => transactions,

  /** Memo, blank line, details. The orchestrator adds the ID of a pending transaction. */
  buildTransactionNotes: ({ memo, technicalDetails }) => [memo, technicalDetails].filter(Boolean).join('\n\n'),

  reconcilePending({ accountId, pendingTag, monarchPendingTransactions, metadata }) {
    const { wealthsimpleAccount, stripStoreNumbers } = getStoredAccount(accountId);
    return reconcileWealthsimpleFetchedPending(
      pendingTag,
      monarchPendingTransactions,
      metadata.feed as Record<string, unknown>[],
      wealthsimpleAccount.type,
      { stripStoreNumbers: stripStoreNumbers !== false },
    );
  },

  async fetchBalanceHistory(api: unknown, accountId: string, fromDate: string) {
    const account = getStoredAccount(accountId);
    const { currentBalance } = await (api as WealthsimpleClient).getBalance(accountId);
    return needsBalanceReconstruction(account.wealthsimpleAccount.type)
      ? rebuildBalances(account, fromDate, currentBalance)
      : loadBalanceHistory(account.wealthsimpleAccount, fromDate, currentBalance);
  },

  /** Save where the next rebuild of the balances starts */
  onBalanceUploaded({ accountId, balances, firstSync }) {
    const { wealthsimpleAccount: account } = getStoredAccount(accountId);
    const today = balances[balances.length - 1];
    const lookbackStart =
      firstSync && needsBalanceReconstruction(account.type)
        ? pickCheckpoint(balances, today.date, getLookbackForInstitution('wealthsimple'), getOpeningDate(account))
        : null;
    accountService.updateAccountInList('wealthsimple', accountId, { balanceCheckpoint: lookbackStart ?? today });
  },

  /**
   * The day the account was opened. Only an account whose balances are rebuilt
   * from transactions asks about it, because the user can leave that out.
   */
  async suggestStartDate(_api, accountId) {
    const account = getStoredAccount(accountId);
    return {
      date: getFirstSyncDate(account.wealthsimpleAccount),
      description: 'Account opening date',
      confirmed: !needsBalanceReconstruction(account.wealthsimpleAccount.type) || hasUploads(account),
    };
  },

  /** The fields stored under `wealthsimpleAccount` in the accounts list. */
  buildAccountEntry: ({ accountId: _accountId, displayName: _displayName, ...account }) => account,

  fetchPositions: (_api, accountId) => fetchPositions(accountId, getStoredAccount(accountId).wealthsimpleAccount.type),
  holdingsHooks,
};

export default syncHooks;
