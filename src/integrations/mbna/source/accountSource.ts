/**
 * MBNA as a source: loads a card once for all sinks
 *
 * @module integrations/mbna/source/accountSource
 */

import { debugLog, formatDate } from '../../../core/utils';
import { toWords, withoutGaps } from '../../../services/fistfulUploads/bankFacts';
import { hold, loadOnce, type AccountSource } from '../../accountSource';
import { cutTransactions, type MbnaApiClient } from './api';
import { toFacts } from './facts';
import type { MbnaMetadata } from './types';

const source: AccountSource<MbnaApiClient> = {
  open: (api, { accountId, displayName, known }) => ({
    async describe() {
      const endingIn = toWords(known.endingIn);
      return withoutGaps({
        institution: 'mbna',
        number: accountId,
        name: toWords(known.cardName) ?? displayName,
        type: 'credit_card' as const,
        currency: 'CAD',
        last4: endingIn && /^\w{1,4}$/.test(endingIn) ? endingIn : undefined,
      });
    },

    async load(start, { onProgress }) {
      onProgress('Fetching current cycle...');
      // The balance and the current cycle are in one snapshot
      const loadBalance = loadOnce(() => api.getBalance(accountId));
      const balance = await hold(loadBalance);
      const transactions = await hold(async () =>
        api.getTransactions(accountId, start, (await loadBalance()).raw, {
          onProgress: (current, total) => onProgress(`Loading statement ${current}/${total}...`),
        }),
      );
      return {
        rows(from) {
          const { allSettled, allPending, statements, currentCycle, complete } = cutTransactions(transactions(), from);
          const metadata: MbnaMetadata = {
            statements: statements.map(({ closingDate, statementBalance, transactions: listed }) => ({
              closingDate,
              statementBalance,
              transactions: listed,
            })),
            currentCycle,
          };
          // MBNA lists the newest first. Its own order within a day is kept.
          return {
            settled: [...allSettled].reverse(),
            pending: [...allPending].reverse(),
            metadata,
            sourceDataComplete: complete,
          };
        },
        balance: () => balance().currentBalance,
        creditLimit: () => balance().creditLimit,
        toFacts: async (from) => toFacts(cutTransactions(transactions(), from), balance(), from.slice(0, 7)),
      };
    },
  }),

  /**
   * Suggest a start date for first sync based on MBNA statement closing dates.
   *
   * Fetches available closing dates and returns 30 days before the oldest one,
   * giving users a reasonable default that covers their full statement history.
   */
  async suggestStartDate(api, accountId) {
    try {
      const closingDates = await api.getClosingDates(accountId);
      if (closingDates.length > 0) {
        const oldest = closingDates[closingDates.length - 1]; // sorted newest-first
        const d = new Date(`${oldest}T00:00:00`);
        d.setDate(d.getDate() - 30);
        const suggestedDate = formatDate(d);
        debugLog(`[MBNA hooks] Suggested start date: ${suggestedDate} (30 days before oldest closing date ${oldest})`);
        return { date: suggestedDate, description: '30 days before oldest statement' };
      }
    } catch (error) {
      debugLog('[MBNA hooks] Could not fetch closing dates for start date suggestion:', (error as Error).message);
    }
    return null;
  },
};

export default source;
