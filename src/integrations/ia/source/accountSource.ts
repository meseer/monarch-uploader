/**
 * iA Financial Group as a source: loads an account once for all sinks
 *
 * @module integrations/ia/source/accountSource
 */

import { debugLog } from '../../../core/utils';
import { toWords, withoutGaps } from '../../../services/fistfulUploads/bankFacts';
import { hold, type AccountSource } from '../../accountSource';
import type { IaApiClient } from './api';
import { toFacts } from './facts';
import type { IaExport } from './types';

/** An unreadable row without a date stays: nothing says that it is older. */
const cutExport = ({ rows, invalid }: IaExport, from: string): IaExport => ({
  rows: rows.filter(({ date }) => date >= from),
  invalid: invalid.filter(({ date }) => !date || date >= from),
});

const source: AccountSource<IaApiClient> = {
  open: (api, { accountId, displayName, known }) => ({
    async describe() {
      const label = toWords(known.contractLabel);
      return withoutGaps({
        institution: 'ia',
        number: accountId,
        name: displayName,
        type: 'investment' as const,
        bankType: [label, toWords(known.subLabel)].filter(Boolean).join(', ') || undefined,
        plan: label && /^(rrsp|tfsa)$/i.test(label) ? `group_${label.toLowerCase()}` : undefined,
        currency: 'CAD',
      });
    },

    async load(start, { onProgress }) {
      onProgress('Downloading the transaction export...');
      const transactions = await hold(() => api.getTransactions(accountId, start));
      const balance = await hold(() => api.getBalance(accountId));
      return {
        rows(from) {
          const { rows, invalid } = cutExport(transactions(), from);
          return { settled: rows, pending: [], metadata: {}, invalid };
        },
        balance: () => balance().currentBalance,
        toFacts: async (from) => toFacts(cutExport(transactions(), from), balance().currentBalance, from.slice(0, 7)),
      };
    },
  }),

  // The portal exposes no account-open date, so the first sync starts at the
  // oldest transaction of this account, found by exporting from the earliest
  // year the portal offers. No transactions (or no lookup) falls back to the
  // generic default.
  async suggestStartDate(api, accountId) {
    try {
      const earliestYearStart = await api.getEarliestAvailableDate(accountId);
      if (!earliestYearStart) return null;

      const { rows } = await api.getTransactions(accountId, earliestYearStart);
      const oldest = rows.map((row) => row.date).sort()[0];
      if (oldest) return { date: oldest, description: 'Date of the oldest transaction in this account' };
    } catch (error) {
      debugLog('[iA] Could not determine the oldest transaction date:', (error as Error).message);
    }
    return null;
  },
};

export default source;
