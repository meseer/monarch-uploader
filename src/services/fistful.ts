/**
 * Fistful connection service.
 *
 * Fistful is optional and off until the user signs in. While it is off, the
 * script makes no request to fistful.app at all. Only on or off is stored, and
 * when the user said "Not now"; who is signed in is always asked, never remembered (ADR-010, ADR-012).
 */

import { STORAGE } from '../core/config';
import { debugLog } from '../core/utils';
import {
  deleteFistfulConnection, fetchFistfulConnection, FistfulUpdateNeededError, type FistfulConnection,
} from '../api/fistful';

declare function GM_getValue(key: string, defaultValue?: unknown): unknown;
declare function GM_setValue(key: string, value: unknown): void;

export { FistfulUpdateNeededError, type FistfulConnection };

const POLL_INTERVAL_MS = 2000;
const CONNECT_TIMEOUT_MS = 10 * 60 * 1000;
const OFFER_SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

/** Whether somebody was signed in the last time Fistful was asked */
export function isFistfulEnabled(): boolean {
  return GM_getValue(STORAGE.FISTFUL_ENABLED, false) === true;
}

function setEnabled(enabled: boolean): void {
  if (enabled !== isFistfulEnabled()) GM_setValue(STORAGE.FISTFUL_ENABLED, enabled);
}

/** Whether the user said "Not now" to the offer less than 30 days ago */
export function isFistfulOfferSnoozed(): boolean {
  return Date.now() < Number(GM_getValue(STORAGE.FISTFUL_OFFER_SNOOZED_UNTIL, 0));
}

/** Leave the user alone with the offer for 30 days */
export function snoozeFistfulOffer(): void {
  GM_setValue(STORAGE.FISTFUL_OFFER_SNOOZED_UNTIL, Date.now() + OFFER_SNOOZE_MS);
}

/** Who this browser is connected to, or null */
export async function getFistfulConnection(): Promise<FistfulConnection | null> {
  const connection = await fetchFistfulConnection();
  setEnabled(connection !== null);
  return connection;
}

/** End this browser's connection, which turns Fistful off */
export async function disconnectFistful(): Promise<void> {
  await deleteFistfulConnection();
  setEnabled(false);
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done);
  });
}

/**
 * Wait until the user has connected this browser in the Fistful window.
 *
 * Asks Fistful instead of watching the window: Google's sign-in page can cut
 * the link between the two windows, and the window then reads as closed while
 * the user is still signing in.
 * @param signal - Stops the wait
 * @returns The new connection, or null when stopped or after 10 minutes
 * @throws FistfulUpdateNeededError when this version is too old, since asking again can't help
 */
export async function waitForFistfulConnection(signal: AbortSignal): Promise<FistfulConnection | null> {
  const giveUpAt = Date.now() + CONNECT_TIMEOUT_MS;
  // A request that hangs must not keep the user waiting after they pressed Cancel
  const stopped = new Promise<null>((resolve) => { signal.addEventListener('abort', () => resolve(null), { once: true }); });
  while (!signal.aborted && Date.now() < giveUpAt) {
    try {
      const connection = await Promise.race([getFistfulConnection(), stopped]);
      if (connection) return signal.aborted ? null : connection;
    } catch (error) {
      if (error instanceof FistfulUpdateNeededError) throw error;
      debugLog('Fistful connection check failed, trying again:', error);
    }
    await pause(POLL_INTERVAL_MS, signal);
  }
  return null;
}
