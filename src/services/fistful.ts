/**
 * Fistful connection service.
 *
 * Fistful is optional and off by default. While it is off, the script makes no
 * request to fistful.app at all. Only the on/off choice is stored; whether this
 * browser is connected is always asked, never remembered (ADR-010, ADR-012).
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

/** The disconnect under way, if any. Questions about the connection wait for it, or they could be answered with the old state. */
let ending: Promise<unknown> = Promise.resolve();

/** Whether the user turned Fistful on */
export function isFistfulEnabled(): boolean {
  return GM_getValue(STORAGE.FISTFUL_ENABLED, false) === true;
}

/** Turn Fistful on */
export function enableFistful(): void {
  GM_setValue(STORAGE.FISTFUL_ENABLED, true);
}

/**
 * Turn Fistful off, and end this browser's connection so that nothing stays
 * connected out of sight
 * @returns False when Fistful could not be reached to end the connection
 */
export async function disableFistful(): Promise<boolean> {
  GM_setValue(STORAGE.FISTFUL_ENABLED, false);
  try {
    await disconnectFistful();
    return true;
  } catch (error) {
    debugLog('Could not end the Fistful connection:', error);
    return false;
  }
}

/** Who this browser is connected to, or null */
export async function getFistfulConnection(): Promise<FistfulConnection | null> {
  await ending;
  return fetchFistfulConnection();
}

/** End this browser's connection */
export function disconnectFistful(): Promise<void> {
  const request = deleteFistfulConnection();
  ending = request.catch(() => undefined);
  return request;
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
      debugLog('Fistful connection check failed, trying again:', error);
    }
    await pause(POLL_INTERVAL_MS, signal);
  }
  return null;
}
