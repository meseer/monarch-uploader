/**
 * Canada Life sync hooks: the Canada Life side of the generic sync orchestrator.
 *
 * @module integrations/canadalife/sinks/monarch/syncHooks
 */

import type { SyncHooks } from '../../../types';
import type { CanadaLifeActivity } from '../../source/types';
import { getActivityIdFields, leaveOutRepeated, processActivity } from './transactions';

const syncHooks: SyncHooks = {
  prepareRows: async (rows) => ({
    ...rows,
    settled: leaveOutRepeated(rows.settled as CanadaLifeActivity[]),
    pending: leaveOutRepeated(rows.pending as CanadaLifeActivity[]),
  }),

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
};

export default syncHooks;
