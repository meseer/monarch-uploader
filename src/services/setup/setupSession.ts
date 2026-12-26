/**
 * Setup Session
 *
 * When the setup is saved to Fistful: right after a change for what Fistful
 * can read, and after a sync for everything. Holds the key for as long as this
 * page is open. No error in here reaches a sync.
 */

import { FistfulRefusedError, takeHandover } from '../../api/fistfulSetup';
import { debugLog } from '../../core/utils';
import { STORAGE } from '../../core/config';
import { browserStorage, onSetupChange } from '../../core/storageAdapter';
import { getFistfulConnection, isFistfulEnabled } from '../fistful';
import {
  forgetSetupCopy, hasUnsavedSetup, isSetupCopyOn, noticeLostSetup, OldSetupKeyError, OtherPersonError, startSetupCopy, updateSetupCopy,
} from './setupCopy';
import { createHandover, type SetupLock } from './setupLock';

/** The window is mostly done at once. Later the user is reading or signing in there. */
const FAST_POLL_MS = 1000;
const SLOW_POLL_MS = 3000;
const FAST_POLLS = 20;
const WINDOW_TIMEOUT_MS = 10 * 60 * 1000;
/** Settings often change several at a time */
const SAVE_DELAY_MS = 2000;

let lock: SetupLock | null = null;

/** Whether the next sync should open the window that gives the key */
export const needsSetupKey = (): boolean => isFistfulEnabled() && isSetupCopyOn() && lock === null;

/**
 * Wait for the key that fistful.app's window leaves for this page
 * @param code - The one the window was opened with
 * @returns Whether it came. Not when stopped, or after 10 minutes.
 */
export async function waitForSetupKey(code: string, signal: AbortSignal): Promise<boolean> {
  const handover = await createHandover(code);
  const giveUpAt = Date.now() + WINDOW_TIMEOUT_MS;
  for (let polls = 0; !signal.aborted && Date.now() < giveUpAt; polls += 1) {
    try {
      const locked = await takeHandover(handover.id);
      if (locked) {
        lock = await handover.open(locked);
        return true;
      }
    } catch (error) {
      // Signed out until the user has finished in the window, or out of reach for a moment
      debugLog('No key from Fistful yet:', error);
    }
    await new Promise((resolve) => { setTimeout(resolve, polls < FAST_POLLS ? FAST_POLL_MS : SLOW_POLL_MS); });
  }
  return false;
}

async function run(update: (personId: string) => Promise<void>): Promise<boolean> {
  try {
    const connection = await getFistfulConnection();
    if (!connection?.setupOwner) return false;
    await update(connection.setupOwner);
    return true;
  } catch (error) {
    debugLog('Could not save the setup to Fistful:', error);
    // Their setup is not this one, so they are asked first, like anybody else
    if (error instanceof OtherPersonError) turnOffSetupCopy();
    // The user started again with a new key. The next sync asks for that one
    if (error instanceof OldSetupKeyError || (error instanceof FistfulRefusedError && error.type === 'key_changed')) lock = null;
    return false;
  }
}

/** Turn it on, with the key that has just come */
export function turnOnSetupCopy(): Promise<boolean> {
  const key = lock;
  return key ? run((personId) => startSetupCopy(personId, key)) : Promise.resolve(false);
}

/** Stop, and leave the copy on Fistful as it is. Signing in again asks anew. */
export function turnOffSetupCopy(): void {
  forgetSetupCopy();
  browserStorage.delete(STORAGE.FISTFUL_SETUP_OFFER_DONE);
  lock = null;
}

/** Save what changed, and take in what is new. Without the key, only what Fistful can read. */
export function saveSetup(): Promise<boolean> {
  return isFistfulEnabled() && isSetupCopyOn() ? run((personId) => updateSetupCopy(personId, lock)) : Promise.resolve(false);
}

/** From now on, save each change of the setup a moment after it was made */
export function watchSetup(): void {
  noticeLostSetup();
  let timer: ReturnType<typeof setTimeout> | undefined;
  onSetupChange(() => {
    clearTimeout(timer);
    if (!isSetupCopyOn()) return;
    timer = setTimeout(() => { if (hasUnsavedSetup(lock !== null)) saveSetup(); }, SAVE_DELAY_MS);
  });
}
