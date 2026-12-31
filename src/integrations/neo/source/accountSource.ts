/**
 * Neo Financial as a source: loads an account once for all sinks
 *
 * @module integrations/neo/source/accountSource
 */

import { getTodayLocal } from '../../../core/utils';
import { toWords, withoutGaps } from '../../../services/fistfulUploads/bankFacts';
import { hold, type AccountSource, type Day } from '../../accountSource';
import { transactionDate, type NeoApiClient } from './api';
import { toFacts } from './facts';

const TYPES = { credit_card: 'credit_card', checking: 'chequing', savings: 'savings' } as const;

const source: AccountSource<NeoApiClient> = {
  open: (api, { accountId, displayName, known }) => ({
    describe: async () =>
      withoutGaps({
        institution: 'neo',
        number: accountId,
        name: displayName,
        type: TYPES[known.accountSubtype as keyof typeof TYPES] ?? ('other' as const),
        bankType: toWords(known.category),
        currency: 'CAD',
        last4: /\((\w{4})\)$/.exec(displayName)?.[1],
      }),

    async load(start, { onProgress }) {
      onProgress('Fetching Neo transactions...');
      const [transactions, balance, creditLimit] = await Promise.all([
        hold(() => api.getTransactions(accountId, start, getTodayLocal())),
        hold(() => api.getBalance(accountId)),
        hold(() => api.getCreditLimit(accountId)),
      ]);
      // Neo keeps what was declined, and what may still be. Neither is sent anywhere
      const confirmedFrom = (from: Day) =>
        transactions().filter((tx) => tx.status === 'CONFIRMED' && transactionDate(tx) >= from);
      return {
        rows: (from) => ({ settled: confirmedFrom(from).reverse(), pending: [], metadata: {} }),
        balance: () => balance().currentBalance,
        creditLimit,
        toFacts: async (from) =>
          toFacts(
            confirmedFrom(from),
            { currentBalance: balance().currentBalance, creditLimit: creditLimit() },
            from.slice(0, 7),
          ),
      };
    },
  }),
};

export default source;
