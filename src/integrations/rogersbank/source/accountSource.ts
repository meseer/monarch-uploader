/**
 * Rogers Bank as a source: loads a card once for all sinks
 *
 * @module integrations/rogersbank/source/accountSource
 */

import { debugLog, formatDate } from '../../../core/utils';
import { withoutGaps } from '../../../services/fistfulUploads/bankFacts';
import { hold, loadOnce, type AccountSource, type Day } from '../../accountSource';
import type { RogersBankApi } from './api';
import { toFacts } from './facts';
import { type RogersRawTransaction, separateActivities } from './transactions';

/** Each round reads up to 1000 activities */
const MOST_ROUNDS = 50;

interface Activities {
  /** Newest first, as Rogers has them */
  all: RogersRawTransaction[];
  complete: boolean;
}

/** Last day of the current month: Rogers dates some activities ahead of today */
function getEndOfCurrentMonth(): Day {
  const now = new Date();
  return formatDate(new Date(now.getFullYear(), now.getMonth() + 1, 0));
}

/**
 * Every activity from this day on. Rogers gives the newest 1000 of a date
 * range, so the rest is asked for with an earlier end.
 */
async function loadActivities(
  api: RogersBankApi,
  accountId: string,
  from: Day,
  signal?: AbortSignal,
): Promise<Activities> {
  const all: RogersRawTransaction[] = [];
  let to = getEndOfCurrentMonth();
  for (let round = 0; round < MOST_ROUNDS; round += 1) {
    if (signal?.aborted) throw new Error('Cancelled');
    const { transactions, truncated } = await api.getTransactions(accountId, from, to);
    if (!truncated) return { all: [...all, ...transactions], complete: true };
    // The oldest day may be cut off in the middle, so it is read again as a whole
    const oldest = transactions
      .map(({ date }) => date ?? '')
      .filter(Boolean)
      .sort()[0];
    const wholeDays = transactions.filter(({ date }) => date !== oldest);
    all.push(...wholeDays);
    if (!oldest || wholeDays.length === 0 || oldest <= from) break;
    to = oldest;
  }
  debugLog('[rogersbank] Not every activity could be loaded');
  return { all, complete: false };
}

/** By the day that Rogers goes by, which for a pending activity can differ from the local one */
const separateFrom = (all: RogersRawTransaction[], from: Day) =>
  separateActivities(all.filter(({ date }) => !date || date >= from));

const source: AccountSource<RogersBankApi> = {
  open(api, { accountId, displayName }) {
    const loadDetails = loadOnce(() => api.getAccountDetails(accountId));

    return {
      async describe() {
        const { openedDate } = await loadDetails();
        return withoutGaps({
          institution: 'rogersbank',
          number: accountId,
          name: displayName,
          type: 'credit_card' as const,
          currency: 'CAD',
          opened: openedDate?.slice(0, 10),
        });
      },

      async load(start, { onProgress, signal }) {
        onProgress('Fetching transactions...');
        const details = await hold(loadDetails);
        const activities = await hold(() => loadActivities(api, accountId, start, signal));
        return {
          rows(from) {
            const { all, complete } = activities();
            const { settled, pending } = separateFrom(all, from);
            return { settled, pending, metadata: { settled }, sourceDataComplete: complete };
          },
          balance: () => details().balance,
          creditLimit: () => details().creditLimit,
          async toFacts(from) {
            const { all, complete } = activities();
            return toFacts(separateFrom(all, from), details(), { from: from.slice(0, 7), complete });
          },
        };
      },
    };
  },

  /** The day the account was opened */
  async suggestStartDate(api, accountId) {
    try {
      const { openedDate } = await api.getAccountDetails(accountId);
      return openedDate ? { date: openedDate, description: 'Account open date' } : null;
    } catch (error) {
      debugLog('[rogersbank] Could not read the account open date:', (error as Error).message);
      return null;
    }
  },
};

export default source;
