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
import { isFromThisHousehold } from './household';
import {
  forgetSetupCopy, hasUnsavedSetup, isSetupCopyOn, OldSetupKeyError, OtherPersonError, readAccountsOnFistful, startSetupCopy, updateSetupCopy,
} from './setupCopy';
import { readAccountContents } from './setupParts';
import { createHandover, type SetupLock } from './setupLock';

/** The window is mostly done at once. Later the user is reading or signing in there. */
const FAST_POLL_MS = 1000;
const SLOW_POLL_MS = 3000;
const FAST_POLLS = 20;
const WINDOW_TIMEOUT_MS = 10 * 60 * 1000;
/** Settings often change several at a time */
const SAVE_DELAY_MS = 2000;

let lock: SetupLock | null = null;
/** The user said that the setup is right for the Monarch household, so this page does not ask again */
let isAnyHouseholdFine = false;

/** Whether the next sync should open the window that gives the key */
export const needsSetupKey = (): boolean => isSetupCopyOn() && lock === null;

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

/** What an error means for the key and the copy */
function reactTo(error: unknown): void {
  // Their setup is not this one, so they are asked first, like anybody else
  if (error instanceof OtherPersonError) turnOffSetupCopy();
  // The user started again with a new key. The next sync asks for that one
  if (error instanceof OldSetupKeyError || (error instanceof FistfulRefusedError && error.type === 'key_changed')) lock = null;
}

/** @returns What the update gave, or null when it failed */
async function run<T>(update: (personId: string) => Promise<T>): Promise<T | null> {
  try {
    const connection = await getFistfulConnection();
    return connection?.setupOwner ? await update(connection.setupOwner) : null;
  } catch (error) {
    debugLog('Could not save the setup to Fistful:', error);
    reactTo(error);
    return null;
  }
}

/**
 * Unless it is on, nothing was taken in or saved. otherHousehold: the user has
 * to say whether to go on. noMonarch: Monarch has to be open to find that out.
 */
export type TurnedOn = 'on' | 'otherHousehold' | 'noMonarch' | 'failed';

/**
 * Turn it on, with the key that has just come
 * @param anyway - Whichever Monarch household it is from
 */
export async function turnOnSetupCopy(anyway = false): Promise<TurnedOn> {
  const key = lock;
  if (!key) return 'failed';
  isAnyHouseholdFine ||= anyway;
  return await run(async (personId): Promise<TurnedOn> => {
    if (!isAnyHouseholdFine) {
      const accounts = await readAccountsOnFistful(key);
      const isKnown = await isFromThisHousehold(accounts).catch(() => null);
      if (!isKnown) return isKnown === null ? 'noMonarch' : 'otherHousehold';
    }
    await startSetupCopy(personId, key);
    return 'on';
  }) ?? 'failed';
}

/** Stop, and leave the copy on Fistful as it is. Signing in again asks anew. */
export function turnOffSetupCopy(): void {
  forgetSetupCopy();
  browserStorage.delete(STORAGE.FISTFUL_SETUP_OFFER_DONE);
  lock = null;
  isAnyHouseholdFine = false;
}

/** Save what changed, and take in what is new. Without the key, only what Fistful can read. */
export async function saveSetup(): Promise<boolean> {
  return isFistfulEnabled() && isSetupCopyOn() && await run((personId) => updateSetupCopy(personId, lock).then(() => true)) !== null;
}

/** What a sync needs to share its record of uploads with the user's other browsers */
export interface SharedSetup {
  lock: SetupLock;
  owner: string;
}

let shared: SharedSetup | null = null;

/** Set while the setup is on Fistful and this sync has it. Without it, only this browser's record counts. */
export const getSharedSetup = (): SharedSetup | null => shared;

/**
 * Get the newest setup before a sync. With the copy on, no sync may start
 * without it: this browser alone can't tell what another one has uploaded.
 * @param anyHousehold - The user said that the Monarch household is right
 * @returns ready: go on. otherHousehold: Monarch knows none of the accounts, so ask before they get mapped anew in every browser. locked: the window has to give the key, or the user has to sign in there.
 */
export async function loadSetupForSync(anyHousehold = false): Promise<'ready' | 'otherHousehold' | 'locked' | 'unreachable'> {
  shared = null;
  isAnyHouseholdFine ||= anyHousehold;
  if (!isSetupCopyOn()) return 'ready';
  try {
    const connection = await getFistfulConnection();
    if (!connection) lock = null;
    // Fistful has stopped keeping setups, so there is nothing to share
    else if (!connection.setupOwner) return 'ready';
    if (!lock || !connection?.setupOwner) return 'locked';
    const next = { lock, owner: connection.setupOwner };
    await updateSetupCopy(next.owner, next.lock);
    // Without an answer the sync goes on, and says itself what is wrong with Monarch
    if (!isAnyHouseholdFine && !await isFromThisHousehold(readAccountContents()).catch(() => true)) return 'otherHousehold';
    shared = next;
    return 'ready';
  } catch (error) {
    debugLog('Could not get the setup from Fistful:', error);
    reactTo(error);
    if (!isSetupCopyOn()) return 'ready';
    return lock ? 'unreachable' : 'locked';
  }
}

/** The key opened nothing in the middle of a sync */
export function dropSetupKey(): void {
  lock = null;
  shared = null;
}

/** From now on, save each change of the setup a moment after it was made */
export function watchSetup(): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  onSetupChange(() => {
    clearTimeout(timer);
    if (!isSetupCopyOn()) return;
    timer = setTimeout(() => { if (hasUnsavedSetup(lock !== null)) saveSetup(); }, SAVE_DELAY_MS);
  });
}
