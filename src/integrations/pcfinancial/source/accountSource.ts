/**
 * PC Financial as a source: loads an account once for all sinks
 *
 * @module integrations/pcfinancial/source/accountSource
 */

import { debugLog } from '../../../core/utils';
import { toWords, withoutGaps } from '../../../services/fistfulUploads/bankFacts';
import { hold, type AccountSource } from '../../accountSource';
import type { PcFinancialApiClient } from './api';
import { toFacts } from './facts';

const source: AccountSource<PcFinancialApiClient> = {
  open: (api, { accountId, displayName, known }) => ({
    async describe() {
      const isCard = known.accountType !== 'depository';
      const endingIn = toWords(known.endingIn);
      return withoutGaps({
        institution: 'pcfinancial',
        number: accountId,
        name: displayName,
        type: isCard ? ('credit_card' as const) : ('chequing' as const),
        bankType: toWords(known.productType),
        currency: 'CAD',
        last4: endingIn && /(\w{4})$/.exec(endingIn)?.[1],
        opened: (await api.getAccountOpenedDate(accountId)) ?? undefined,
      });
    },

    async load(start, { onProgress }) {
      onProgress('Fetching posted transactions...');
      const posted = await hold(() => api.getPostedTransactions(accountId, start));
      onProgress('Fetching pending transactions...');
      const pending = await hold(() => api.getPendingTransactions(accountId));
      const details = await hold(() => api.getBalance(accountId));
      return {
        rows(from) {
          const settled = posted()(from);
          const waiting = pending();
          return {
            settled: settled.transactions,
            // Posted-but-unsettled records join the authorizations, oldest first
            pending: [...settled.unsettled, ...waiting.transactions].sort((a, b) =>
              a.authorizedTimestamp.localeCompare(b.authorizedTimestamp),
            ),
            metadata: {},
            invalid: [...settled.invalid, ...waiting.invalid],
          };
        },
        balance: () => details().currentBalance,
        creditLimit: () => details().creditLimit,
        toFacts: async (from) => toFacts(posted()(from), pending(), details(), from.slice(0, 7)),
      };
    },
  }),

  /** The day the account was opened */
  async suggestStartDate(api, accountId) {
    try {
      const dateOpened = await api.getAccountOpenedDate(accountId);
      if (dateOpened) return { date: dateOpened, description: 'Account opening date' };
    } catch (error) {
      debugLog('[PC Financial] Could not fetch account opening date:', (error as Error).message);
    }
    return null;
  },
};

export default source;
