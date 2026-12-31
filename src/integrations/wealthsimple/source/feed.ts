/** The activity feed of an account. */

import { formatDate } from '../../../core/utils';
import wealthsimpleApi from './api';
import type { WealthsimpleTransaction } from './transactions';

const localDate = (tx: WealthsimpleTransaction): string | null =>
  tx.occurredAt ? formatDate(new Date(tx.occurredAt)) : null;

/**
 * @returns The feed since a day, newest first. Every page is loaded once: an
 * earlier day goes on where the pages stopped.
 */
export function openFeed(accountId: string): (fromDate: string) => Promise<WealthsimpleTransaction[]> {
  const endDate = new Date().toISOString();
  const rows: WealthsimpleTransaction[] = [];
  let cursor: string | null = null;
  let isDone = false;
  let oldest: string | null = null;
  let last: Promise<void> = Promise.resolve();

  async function loadUntil(fromDate: string): Promise<void> {
    while (!isDone && (oldest === null || oldest >= fromDate)) {
      const { items, nextCursor } = await wealthsimpleApi.fetchTransactionPage(accountId, endDate, cursor);
      for (const item of items as unknown as WealthsimpleTransaction[]) {
        rows.push(item);
        const date = localDate(item);
        if (date && (oldest === null || date < oldest)) oldest = date;
      }
      cursor = nextCursor;
      isDone = items.length === 0 || nextCursor === null;
    }
  }

  return async (fromDate) => {
    // One after the other, so that two callers never ask for the same page
    last = last.catch(() => {}).then(() => loadUntil(fromDate));
    await last;
    return rows.filter((tx) => (localDate(tx) ?? fromDate) >= fromDate);
  };
}
