/**
 * Fistful connection service.
 *
 * Fistful is optional and off until the user signs in. Signed in or not, the
 * script sends a random number and its version once a day, for counting devices,
 * and how syncs went unless the user turns that off (syncReport.ts). Only on or
 * off is stored, that number, and that the user answered the first offer; who is
 * signed in is always asked, never remembered (ADR-010, ADR-012).
 */

import { STORAGE } from '../core/config';
import { debugLog } from '../core/utils';
import scriptInfo from '../scriptInfo.json';
import {
  deleteFistfulConnection, fetchFistfulConnection, FistfulUpdateNeededError, reportFistfulUse, type FistfulConnection,
} from '../api/fistful';

declare function GM_getValue(key: string, defaultValue?: unknown): unknown;
declare function GM_setValue(key: string, value: unknown): void;

export { FistfulUpdateNeededError, type FistfulConnection };

const POLL_INTERVAL_MS = 2000;
const CONNECT_TIMEOUT_MS = 10 * 60 * 1000;

/** Whether somebody was signed in the last time Fistful was asked */
export function isFistfulEnabled(): boolean {
  return GM_getValue(STORAGE.FISTFUL_ENABLED, false) === true;
}

function setEnabled(enabled: boolean): void {
  if (enabled !== isFistfulEnabled()) GM_setValue(STORAGE.FISTFUL_ENABLED, enabled);
}

/** Whether the user has answered the offer that the first sync waits for */
export function isFirstFistfulOfferDone(): boolean {
  return GM_getValue(STORAGE.FISTFUL_FIRST_OFFER_DONE, false) === true;
}

export function finishFirstFistfulOffer(): void {
  GM_setValue(STORAGE.FISTFUL_FIRST_OFFER_DONE, true);
}

/** Counting runs one at a time, so signing in during a slow count is always told last */
let counting: Promise<void> = Promise.resolve();

/**
 * Tell Fistful once a day that this device is in use, with the script's version,
 * and at once when it was updated or somebody signed in or out. The number is
 * made for this alone.
 *
 * Never throws: nothing in the script depends on it. What did not get through
 * is sent again the next time.
 */
export function countDevice(signedIn: boolean): Promise<void> {
  counting = counting.then(() => sendCount(signedIn)).catch((error) => debugLog('Could not count this device:', error));
  return counting;
}

interface CountedDevice {
  id?: string;
  sentOn?: string;
  signedIn?: boolean;
  version?: string;
}

function readDevice(): CountedDevice {
  return GM_getValue(STORAGE.FISTFUL_DEVICE, {}) as CountedDevice;
}

async function sendCount(signedIn: boolean): Promise<void> {
  const last = readDevice();
  const now = { sentOn: new Date().toISOString().slice(0, 10), signedIn, version: scriptInfo.version };
  if (last.sentOn === now.sentOn && last.signedIn === signedIn && last.version === now.version) return;
  const id = last.id ?? crypto.randomUUID();
  // Kept before it is sent, so a lost answer does not make this device count twice
  if (!last.id) GM_setValue(STORAGE.FISTFUL_DEVICE, { id });
  await reportFistfulUse(id, signedIn);
  GM_setValue(STORAGE.FISTFUL_DEVICE, { id, ...now });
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
