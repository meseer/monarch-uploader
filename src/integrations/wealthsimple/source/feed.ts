/** The activity feed of an account, loaded once for everything in a sync that needs it. */

import { extendReadCache } from '../../../core/readCache';
import { formatDate } from '../../../core/utils';
import type { WealthsimpleTransaction } from '../sinks/monarch/transactionRulesHelpers';
import wealthsimpleApi from './api';

interface FeedState {
  endDate: string;
  cursor: string | null;
  done: boolean;
  items: WealthsimpleTransaction[];
  oldestDate: string | null;
}

const localDate = (tx: WealthsimpleTransaction): string | null =>
  tx.occurredAt ? formatDate(new Date(tx.occurredAt as string)) : null;

/**
 * The activity feed since `fromDate`, newest first. Full pages are kept so
 * later steps of the same sync that ask for an earlier date continue from
 * where pagination stopped instead of re-fetching already-loaded pages.
 */
export async function loadFeed(accountId: string, fromDate: string): Promise<WealthsimpleTransaction[]> {
  const state = await extendReadCache<FeedState>(
    `wealthsimple-feed:${accountId}`,
    () => ({ endDate: new Date().toISOString(), cursor: null, done: false, items: [], oldestDate: null }),
    async (cached) => {
      while (!cached.done && (cached.oldestDate === null || cached.oldestDate >= fromDate)) {
        const { items, nextCursor } = await wealthsimpleApi.fetchTransactionPage(
          accountId,
          cached.endDate,
          cached.cursor,
        );
        if (items.length === 0) {
          cached.done = true;
          break;
        }
        for (const item of items as unknown as WealthsimpleTransaction[]) {
          cached.items.push(item);
          const date = localDate(item);
          if (date && (cached.oldestDate === null || date < cached.oldestDate)) cached.oldestDate = date;
        }
        cached.cursor = nextCursor;
        cached.done = nextCursor === null;
      }
    },
  );
  return state.items.filter((tx) => {
    const date = localDate(tx);
    return !date || date >= fromDate;
  });
}
