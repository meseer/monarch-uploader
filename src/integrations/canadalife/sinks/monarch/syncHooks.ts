/**
 * Canada Life sync hooks: the Canada Life side of the generic sync orchestrator.
 *
 * @module integrations/canadalife/sinks/monarch/syncHooks
 */

import bankFacts from '../fistful/bankFacts';
import { debugLog, getTodayLocal } from '../../../../core/utils';
import type { SyncHooks } from '../../../types';
import type { CanadaLifeApi } from '../../source/api';
import type { CanadaLifeAccount, CanadaLifeActivity } from '../../source/types';
import { buildMissingAccountsPrompt } from './missingAccounts';
import { fetchActivities, getActivityIdFields, processActivity } from './transactions';
import { isPendingActivity } from '../../source/activities';

/** The day the plan was opened, or null when Canada Life does not say. */
async function getEnrollmentDate(api: CanadaLifeApi, accountId: string): Promise<string | null> {
  const account = (await api.getAccounts()).find((candidate) => candidate.accountId === accountId);
  return account?.EnrollmentDate?.slice(0, 10) || null;
}

/** `fromDate`, or the day the plan was opened when that is later: there is nothing before it. */
async function clampToEnrollment(api: CanadaLifeApi, accountId: string, fromDate: string): Promise<string> {
  const enrollmentDate = await getEnrollmentDate(api, accountId);
  return enrollmentDate && enrollmentDate > fromDate ? enrollmentDate : fromDate;
}

const syncHooks: SyncHooks = {
  async fetchTransactions(api: unknown, accountId: string, fromDate: string, callbacks) {
    const client = api as CanadaLifeApi;
    const startDate = await clampToEnrollment(client, accountId, fromDate);
    const { activities, invalid } = await fetchActivities(client, accountId, startDate, getTodayLocal(), callbacks);
    return {
      settled: activities.filter((activity) => !isPendingActivity(activity)),
      pending: activities.filter(isPendingActivity),
      metadata: {},
      invalid,
    };
  },

  processTransactions(settled, pending, { includePending }) {
    return {
      settled: (settled as CanadaLifeActivity[]).map(processActivity),
      pending: includePending ? (pending as CanadaLifeActivity[]).map(processActivity) : [],
    };
  },

  // Canada Life has no transaction IDs: settled and pending ones are both known by their hash
  getSettledRefId: (tx) => String(tx.txHashId || ''),
  getPendingRefId: (tx) => String(tx.txHashId || ''),

  /**
   * The activity type and units change when a contribution is invested, and the
   * hash with them. A pending transaction therefore never matches its settled
   * version: once it is gone from the feed it is deleted from Monarch, and the
   * settled one is uploaded as new.
   */
  getPendingIdFields: (tx) => getActivityIdFields(tx as CanadaLifeActivity),
  getSettledAmount: (tx) => (tx as CanadaLifeActivity).Amount || 0,

  // Activity types map directly to categories, so there is nothing to ask
  resolveCategories: async (transactions) => transactions,

  buildTransactionNotes: (tx) => [tx.notes, tx.isPending ? tx.pendingId : ''].filter(Boolean).join('\n'),

  async fetchBalanceHistory(api: unknown, accountId: string, fromDate: string, { onProgress, signal }) {
    const client = api as CanadaLifeApi;
    const startDate = await clampToEnrollment(client, accountId, fromDate);
    return client.loadBalanceHistory(accountId, startDate, getTodayLocal(), {
      signal,
      onProgress: (current, total) => onProgress(`Loading balances (${current}/${total})...`),
    });
  },

  async suggestStartDate(api: unknown, accountId: string) {
    try {
      const date = await getEnrollmentDate(api as CanadaLifeApi, accountId);
      return date ? { date, description: 'Plan enrollment date' } : null;
    } catch (error) {
      debugLog('[Canada Life] Could not read the enrollment date:', (error as Error).message);
      return null;
    }
  },

  /** The fields stored under `canadalifeAccount` in the accounts list. */
  buildAccountEntry(account) {
    return {
      id: account.accountId,
      agreementId: account.agreementId,
      nickname: account.EnglishShortName || account.displayName,
      EnglishShortName: account.EnglishShortName,
      LongNameEnglish: account.LongNameEnglish,
      EnrollmentDate: account.EnrollmentDate,
    };
  },

  async describeMissingAccounts(api: unknown, listed) {
    return buildMissingAccountsPrompt(await (api as CanadaLifeApi).getSponsorInfo(), listed as CanadaLifeAccount[]);
  },
  bankFacts,
};

export default syncHooks;
