/**
 * Questrade as a source: loads an account once for all sinks
 *
 * @module integrations/questrade/source/accountSource
 */

import { SourceNoDataError } from '../../../core/sourceErrors';
import { debugLog, getTodayLocal } from '../../../core/utils';
import { hold, loadOnce, type AccountSource, type Day, type SourceRows } from '../../accountSource';
import type { QuestradeApi } from './api';
import { readTotal } from './balances';
import { describeAccount, toFacts, type LoadedAccount } from './facts';
import type { QuestradeActivity } from './types';

/** An order's trade is in the activity a day or two later */
const ORDER_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const isSince = (date: string | undefined, from: Day): boolean => (date ?? '').slice(0, 10) >= from;

/** A part of the account; null when Questrade has nothing for a closed account on its final sync. */
async function readUnlessClosed<T>(read: () => T | Promise<T>, finalSync: boolean | undefined): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (finalSync && error instanceof SourceNoDataError) return null;
    throw error;
  }
}

function loadParts(api: QuestradeApi, accountId: string, start: Day, recently: Day) {
  const details = new Map<string, () => Promise<QuestradeActivity>>();
  // Of the last days in any case: an order is done once its trade is in the activity
  const listsFrom = start < recently ? start : recently;
  return {
    lists: [
      hold(() => api.getActivity(accountId, listsFrom)),
      hold(() => api.getOrders(accountId, listsFrom)),
      hold(() => api.getBalances(accountId)),
    ] as const,
    loadEquityHistory: loadOnce(() => api.getEquityHistory(accountId, start, getTodayLocal())),
    loadPositions: loadOnce(() => api.getPositions(accountId)),
    loadDetails: (row: QuestradeActivity): Promise<QuestradeActivity> => {
      const url = row.transactionUrl as string;
      const load = details.get(url) ?? loadOnce(() => api.getActivityDetails(url));
      details.set(url, load);
      return load();
    },
  };
}

/**
 * Executed orders and activity, both newest first.
 *
 * It needs both: activity lists the trades of executed orders again, so without
 * the orders they could not be told apart. If either fails, there are no
 * transactions, and the next sync covers the same days again.
 */
function toRows({ activity, orders }: LoadedAccount, from: Day, finalSync: boolean | undefined): SourceRows {
  const readList = <T>(read: () => T[]): T[] | null => {
    try {
      return read();
    } catch (error) {
      if (finalSync && error instanceof SourceNoDataError) return null;
      throw error;
    }
  };
  const listedOrders = readList(orders);
  const rows = readList(activity)?.filter(({ transactionDate }) => isSince(transactionDate, from)) ?? [];
  if (!listedOrders) {
    if (rows.length === 0) throw new SourceNoDataError('Questrade has no transactions for the account');
    throw new Error('Questrade returned transactions without orders, so trades could be uploaded twice');
  }
  return {
    settled: rows,
    pending: [],
    metadata: { orders: listedOrders.filter(({ updatedDateTime }) => isSince(updatedDateTime, from)) },
  };
}

const source: AccountSource<QuestradeApi> = {
  open: (api, { accountId, displayName, known }) => ({
    async describe() {
      // An account that was closed is not listed any more
      const account = (await api.getAccounts()).find((one) => one.accountId === accountId) ?? known;
      return describeAccount(account, accountId, displayName);
    },

    async load(start, { onProgress, finalSync }) {
      onProgress('Fetching orders and transactions...');
      const recently = new Date(Date.now() - ORDER_DAYS * DAY_MS).toISOString().slice(0, 10);
      const { lists, ...later } = loadParts(api, accountId, start, recently);
      const [activity, orders, balances] = await Promise.all(lists);
      const loaded: LoadedAccount = { ...later, activity, orders, balances };
      return {
        rows: (from) => toRows(loaded, from, finalSync),
        balance: () => readTotal(balances()),
        /** Daily equity up to yesterday, then today's balance, which the history lacks. */
        async balanceHistory(from, callbacks) {
          const today = getTodayLocal();
          const history = await readUnlessClosed(loaded.loadEquityHistory, callbacks.finalSync);
          const total = await readUnlessClosed(() => readTotal(balances()), callbacks.finalSync);
          const series = (history ?? [])
            .filter(({ date, totalEquity }) => date && date < today && date >= from && Number.isFinite(totalEquity))
            .map(({ date, totalEquity }) => ({ date: date as string, amount: totalEquity as number }));
          if (total !== null) series.push({ date: today, amount: total });
          if (series.length === 0) throw new SourceNoDataError('Questrade has no balance for the account');
          return series;
        },
        positions: loaded.loadPositions,
        readDetails: async (row) => loaded.loadDetails(row as QuestradeActivity),
        toFacts: async (from) => toFacts(loaded, from, recently),
      };
    },
  }),

  /** First-sync start date: the day the account was opened. */
  async suggestStartDate(api, accountId) {
    try {
      const accounts = await api.getAccounts();
      const createdOn = accounts.find((account) => account.accountId === accountId)?.createdOn?.slice(0, 10);
      return createdOn ? { date: createdOn, description: 'Account opening date' } : null;
    } catch (error) {
      debugLog('[Questrade] Could not read the account opening date:', (error as Error).message);
      return null;
    }
  },
};

export default source;
