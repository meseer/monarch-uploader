/**
 * Webull Canada as a source: loads an account once for all sinks
 *
 * @module integrations/webull/source/accountSource
 */

import { debugLog } from '../../../core/utils';
import { toWords, withoutGaps } from '../../../services/fistfulUploads/bankFacts';
import { hold, type AccountSource } from '../../accountSource';
import { buildFundingRows, buildOrderRows, cutOrderRows } from './activityRows';
import type { WebullApiClient } from './api';
import { readPositions, readTotal } from './assets';
import { toFacts } from './facts';
import { deduplicateStatementTransfers, loadStatements, readStatements } from './statements';
import type { WebullRawFundingTransfer } from './types';

const PLANS = ['tfsa', 'rrsp', 'fhsa', 'resp', 'rrif', 'lira'];

/** null when they could not be loaded, which never stops a sync */
async function loadTransfers(api: WebullApiClient, accountId: string): Promise<WebullRawFundingTransfer[] | null> {
  try {
    return await api.getFundingTransfers(accountId);
  } catch (error) {
    debugLog('[Webull] Funding transfers unavailable:', (error as Error).message);
    return null;
  }
}

const source: AccountSource<WebullApiClient> = {
  open: (api, { accountId, displayName, known }) => ({
    async describe() {
      const account = (await api.getAccountsSummary()).find((one) => one.accountId === accountId) ?? known;
      const plan = String(account.customerType ?? '').toLowerCase();
      return withoutGaps({
        institution: 'webull',
        number: accountId,
        name: displayName,
        type: 'investment' as const,
        bankType: toWords([account.customerType, account.accountType].filter(Boolean).join(', ')),
        plan: PLANS.find((one) => plan.includes(one)),
        currency: 'CAD',
        last4: /([0-9A-Za-z]{4})$/.exec(accountId)?.[1],
      });
    },

    async load(start, { onProgress }) {
      onProgress('Fetching Webull orders & funding...');
      const [orders, transfers, assets] = await Promise.all([
        hold(() => api.getOrders(accountId, start)),
        loadTransfers(api, accountId),
        hold(() => api.getAssetsSummary(accountId)),
      ]);
      const statements = await hold(async () => {
        // Nothing is made of them without the orders, and each one is a file to download
        orders();
        return loadStatements(api, accountId, start, onProgress);
      });
      return {
        async rows(from) {
          const trades = cutOrderRows(orders(), from);
          const funding = buildFundingRows(transfers ?? [], from);
          const fromStatements = await readStatements(statements(), from);
          const invalid = [...trades.invalid, ...fromStatements.invalid];
          if (invalid.length > 0) {
            debugLog(
              `[Webull] ${invalid.length} transaction(s) skipped:`,
              invalid.map((item) => item.reasons.join(' ')),
            );
          }
          return {
            settled: [...trades.rows, ...funding, ...deduplicateStatementTransfers(funding, fromStatements.rows)].sort(
              (a, b) => a.date.localeCompare(b.date) || a.referenceNumber.localeCompare(b.referenceNumber),
            ),
            pending: [],
            metadata: { checkpoints: fromStatements.checkpoints },
            invalid,
          };
        },
        balance: () => readTotal(assets()),
        positions: async () => readPositions(assets()),
        toFacts: async (from) =>
          toFacts(
            {
              orders: orders(),
              transfers,
              statements: await readStatements(statements(), from),
              total: readTotal(assets()),
              positions: readPositions(assets()),
            },
            from,
          ),
      };
    },
  }),

  async suggestStartDate(api, accountId) {
    try {
      const [rawOrders, rawTransfers, stmtMonths] = await Promise.all([
        api.getOrders(accountId),
        loadTransfers(api, accountId),
        api.getStatementDates(accountId).catch(() => []),
      ]);
      const orderDates = buildOrderRows(rawOrders).rows.map((r) => r.date);
      const fundingDates = buildFundingRows(rawTransfers ?? []).map((r) => r.date);
      const oldestActivity = [...orderDates, ...fundingDates].sort()[0] ?? null;
      const earliestMonth = stmtMonths.filter((m) => /^\d{4}-\d{2}$/.test(m)).sort()[0] ?? null;
      const earliestStmtDate = earliestMonth ? `${earliestMonth}-01` : null;

      if (earliestStmtDate && (!oldestActivity || earliestStmtDate < oldestActivity)) {
        return { date: earliestStmtDate, description: 'Earliest available monthly statement' };
      }
      if (oldestActivity) {
        return { date: oldestActivity, description: 'Date of the oldest transaction or funding activity' };
      }
    } catch (error) {
      debugLog('[Webull] Could not determine start date:', (error as Error).message);
    }
    return null;
  },
};

export default source;
