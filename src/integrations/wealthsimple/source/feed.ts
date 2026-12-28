/** The activity feed of an account, loaded once for everything in a sync that needs it. */

import { readOnce } from '../../../core/readCache';
import { formatDate } from '../../../core/utils';
import type { WealthsimpleTransaction } from '../sinks/monarch/transactionRulesHelpers';
import wealthsimpleApi from './api';

/**
 * The activity feed since `fromDate`, newest first. The transactions and the
 * rebuilt balances both need it, so one that goes back far enough is reused.
 */
export async function loadFeed(accountId: string, fromDate: string): Promise<WealthsimpleTransaction[]> {
  const { since, feed } = await readOnce(
    `wealthsimple-feed:${accountId}`,
    async () => ({
      since: fromDate,
      feed: (await wealthsimpleApi.fetchTransactions(accountId, fromDate)) as unknown as WealthsimpleTransaction[],
    }),
    (earlier) => earlier.since <= fromDate,
  );
  if (since === fromDate) return feed;
  return feed.filter(({ occurredAt }) => formatDate(new Date(occurredAt as string)) >= fromDate);
}
