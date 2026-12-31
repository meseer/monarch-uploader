/**
 * Wealthsimple sync hooks: the Wealthsimple side of the generic sync orchestrator.
 *
 * @module integrations/wealthsimple/sinks/monarch/syncHooks
 */

import { getLookbackForInstitution, getTodayLocal } from '../../../../core/utils';
import accountService from '../../../../services/common/accountService';
import type { RebuildBalancesHook, SyncHooks } from '../../../types';
import { needsBalanceReconstruction } from '../../accountTypes';
import type { ConsolidatedAccountBase, ReadDetails } from '../../types';
import { buildBalancesFromCheckpoint, buildDailyBalances, pickCheckpoint } from './balance';
import { holdingsHooks } from './holdings';
import { isAlreadyUploaded } from './transactionIdMatching';
import { getTransactionId } from './transactionRules';
import { processTransactions } from './transactions';
import {
  filterSyncableTransactions,
  processCreditCardTransaction,
  type ProcessedTransaction,
} from './transactionsHelpers';
import { reconcileWealthsimpleFetchedPending } from './transactionsReconciliation';
import type { WealthsimpleTransaction } from '../../source/transactions';
import { type BalancePoint, getOpeningDate } from '../../source/dates';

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
 * Rebuild the balances of an account that has no history at Wealthsimple: a
 * credit card's or line of credit's, from its transactions
 */
const rebuildBalances: RebuildBalancesHook = async ({ accountId, fromDate, currentBalance, readRows }) => {
  const account = getStoredAccount(accountId);
  const loadAmounts = async (from: string): Promise<BalancePoint[]> => {
    const { settled } = await readRows(from);
    return filterSyncableTransactions(
      settled as WealthsimpleTransaction[],
      account.includePendingTransactions !== false,
    ).map((transaction) => processCreditCardTransaction(transaction));
  };
  const today = getTodayLocal();
  const { balanceCheckpoint: checkpoint } = account;
  const isFirstSync = !account.lastSyncDate && !hasUploads(account);
  if (!isFirstSync) {
    if (!checkpoint) return [{ date: today, amount: currentBalance }];
    return buildBalancesFromCheckpoint(await loadAmounts(checkpoint.date), checkpoint, today, currentBalance);
  }

  const beforeToday = buildDailyBalances(await loadAmounts(fromDate), fromDate, today).slice(0, -1);
  return [...beforeToday, { date: today, amount: currentBalance }];
};

const syncHooks: SyncHooks = {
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
  async enrichTransactions(_api, accountId, transactions, { onProgress, readDetails }) {
    const fetched = transactions as unknown as FetchedTransaction[];
    const processed = await processTransactions(getStoredAccount(accountId), '', '', {
      rawTransactions: fetched.map(({ raw }) => raw),
      onProgress,
      readDetails: readDetails as ReadDetails,
    });
    const position = new Map(fetched.map(({ id }, index) => [id, index]));
    return processed.sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0)).map(toUploadedTransaction);
  },

  // `enrichTransactions` already resolved them
  resolveCategories: async (transactions) => transactions,

  /** Memo, blank line, details. The orchestrator adds the ID of a pending transaction. */
  buildTransactionNotes: ({ memo, technicalDetails }) => [memo, technicalDetails].filter(Boolean).join('\n\n'),

  reconcilePending({ accountId, pendingTag, monarchPendingTransactions, metadata, readDetails }) {
    const { wealthsimpleAccount, stripStoreNumbers } = getStoredAccount(accountId);
    return reconcileWealthsimpleFetchedPending(
      pendingTag,
      monarchPendingTransactions,
      metadata.feed as Record<string, unknown>[],
      wealthsimpleAccount.type ?? 'CREDIT_CARD',
      { stripStoreNumbers: stripStoreNumbers !== false, readDetails: readDetails as ReadDetails },
    );
  },

  rebuildBalances,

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

  /** The fields stored under `wealthsimpleAccount` in the accounts list. */
  buildAccountEntry: ({ accountId: _accountId, displayName: _displayName, ...account }) => account,

  holdingsHooks,
};

export default syncHooks;
