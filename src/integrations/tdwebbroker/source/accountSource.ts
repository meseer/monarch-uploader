/**
 * TD WebBroker as a source: loads one currency side of an account once for all sinks
 *
 * @module integrations/tdwebbroker/source/accountSource
 */

import { debugLog, getTodayLocal } from '../../../core/utils';
import { toWords, withoutGaps } from '../../../services/fistfulUploads/bankFacts';
import { hold, loadOnce, type AccountSource } from '../../accountSource';
import { typeLabelFor } from './accounts';
import { cutActivity, fetchActivity } from './activity';
import { buildActivityRows } from './activityRows';
import type { TdApiClient } from './api';
import { earliestActivityDate, tdDate } from './dates';
import { enrichRows } from './enrichRows';
import { findFirstDay, toFacts } from './facts';
import { normalizeOpenOrders } from './openOrders';
import type { TdAccount, TrendMetadata } from './types';

const PLANS = ['tfsa', 'rrsp', 'resp', 'fhsa', 'rrif', 'lira'];

/** A part that the rest is worth syncing without. null when it could not be loaded. */
async function loadOptional<T>(what: string, load: () => Promise<T>): Promise<T | null> {
  try {
    return await load();
  } catch (error) {
    debugLog(`[TD WebBroker] ${what} unavailable:`, (error as Error).message);
    return null;
  }
}

function loadParts(api: TdApiClient, accountId: string, start: string) {
  const loadBalance = loadOnce(() => api.getBalanceSnapshot(accountId));
  return {
    lists: [
      hold(() => api.getAccount(accountId)),
      hold(() => fetchActivity(api, accountId, start, getTodayLocal())),
      hold(loadBalance),
      loadOptional('Open orders', () => api.getOpenOrders(accountId)),
      loadOptional('Balance trend', () => api.getBalanceTrend(accountId)),
    ] as const,
    loadHistoricalOrders: loadOnce(() => api.getHistoricalOrders(accountId)),
    loadPositions: loadOnce(async () => {
      const positions = await api.getPositions(accountId);
      return { ...positions, cashBalance: positions.cashBalance ?? (await loadBalance()).cashBalance };
    }),
  };
}

const source: AccountSource<TdApiClient> = {
  open: (api, { accountId, displayName }) => ({
    async describe() {
      const { nickname, typeCode, currency } = await api.getAccount(accountId);
      const plan = typeLabelFor(typeCode).toLowerCase();
      return withoutGaps({
        institution: 'tdwebbroker',
        number: accountId,
        // Both currency sides have the same nickname
        name: toWords(nickname) ? `${nickname.trim()} (${currency})` : displayName,
        type: 'investment' as const,
        bankType: toWords(typeCode),
        plan: PLANS.includes(plan) ? plan : undefined,
        currency,
      });
    },

    async load(start, { onProgress }) {
      onProgress('Loading activity, orders and balance history from TD...');
      const { lists, loadHistoricalOrders, loadPositions } = loadParts(api, accountId, start);
      const [account, activity, balance, openOrders, trend] = await Promise.all(lists);
      const trendRate =
        trend && (await loadOptional('Exchange rate', () => api.getFxRate(trend.currency || 'CAD', 'CAD')));
      const metadata: TrendMetadata = trendRate
        ? { trendPoints: trend.points, trendRate }
        : { trendPoints: [], trendRate: 1 };
      const balanceRate = await hold(() => api.getFxRate(balance().currency || 'CAD', 'CAD'));

      const loadRows = async (from: string, { currency }: TdAccount) => {
        const { rows, invalid } = await buildActivityRows(accountId, currency, cutActivity(activity(), from), {
          authoritativeFirst: true,
        });
        if (invalid.length > 0) {
          debugLog(
            `[TD WebBroker] ${invalid.length} activity row(s) skipped:`,
            invalid.map((item) => item.reasons.join(' ')),
          );
        }
        return { rows: rows.filter(({ date }) => date >= from), invalid };
      };

      return {
        async rows(from) {
          const { rows, invalid } = await loadRows(from, account());
          const settled = await enrichRows(api, account(), rows, {
            openOrders: openOrders ?? [],
            loadHistoricalOrders,
            loadPositions,
            onProgress,
          });
          return {
            settled,
            pending: normalizeOpenOrders(openOrders ?? [], account().currency),
            metadata: { ...metadata },
            invalid,
            // Without the order list, pending rows must not be read as cancelled
            sourceDataComplete: openOrders !== null,
          };
        },
        /** In CAD, at TD's rate for a USD account */
        balance: () => Math.round(balance().totalMarketValue * balanceRate() * 100) / 100,
        positions: loadPositions,
        async toFacts(from) {
          const firstDay = findFirstDay(from);
          return toFacts(
            { account: account(), openOrders, trend, balance: balance(), loadPositions },
            cutActivity(activity(), firstDay),
            firstDay,
          );
        },
      };
    },
  }),

  // Start of the performance history, else as far back as activity goes.
  async suggestStartDate(api, accountId) {
    try {
      const trend = await api.getBalanceTrend(accountId);
      const start =
        tdDate(trend.startDate) ||
        trend.points
          .map((point) => tdDate(point.date))
          .filter(Boolean)
          .sort()[0];
      if (start) return { date: start, description: 'Start of the performance history' };
    } catch (error) {
      debugLog('[TD WebBroker] Could not read the performance history start:', (error as Error).message);
    }
    return { date: earliestActivityDate(getTodayLocal()), description: 'Oldest activity TD shows (2 years)' };
  },
};

export default source;
