/**
 * Setup Session
 *
 * When the setup is saved to Fistful: right after a change for what Fistful
 * can read, and after a sync for everything. Holds the key, and stores it for the
 * pages of the other institutions. No error in here reaches a sync.
 */

import { FistfulRefusedError, takeHandover } from '../../api/fistfulSetup';
import { debugLog } from '../../core/utils';
import { STORAGE } from '../../core/config';
import { browserStorage, getSetupOnlyOnFistful, onSetupChange } from '../../core/storageAdapter';
import toast from '../../ui/toast';
import { allowUploads, endUploads } from '../../api/fistfulUploads';
import { getFistfulConnection, isFistfulEnabled } from '../fistful';
import {
  forgetDeletedHousehold,
  forgetUploadKeys,
  getUploadKeys,
  isUploadKeys,
  knowsDeletedHousehold,
  storeUploadKeys,
} from '../fistfulUploads/uploadKeys';
import { startAccountTurn } from './accountTurn';
import { isFromThisHousehold } from './household';
import {
  acceptNewSetupKey,
  forgetSetupCopy,
  getSetupOwner,
  hasNewSetupKey,
  hasUnsavedSetup,
  isSetupCopyOn,
  isSetupMissing,
  OldSetupKeyError,
  OtherPersonError,
  readAccountsOnFistful,
  startSetupCopy,
  updateSetupCopy,
} from './setupCopy';
import { hasUntoldRecords, listRecords, readAccountContents } from './setupParts';
import { createHandover, createSetupLock, type HandedOver, type SetupLock } from './setupLock';

/** The window is mostly done at once. Later the user is reading or signing in there. */
const FAST_POLL_MS = 1000;
const SLOW_POLL_MS = 3000;
const FAST_POLLS = 20;
const WINDOW_TIMEOUT_MS = 10 * 60 * 1000;
/** Settings often change several at a time */
const SAVE_DELAY_MS = 2000;
const RETRY_MS = 30 * 1000;
const RECORDS_AT_ONCE = 5;

let lock: SetupLock | null = null;
/** The user said that the setup is right for the Monarch household, so this page does not ask again */
let isAnyHouseholdFine = false;

/** What the next page opens the setup with, on whichever institution it is */
interface StoredKey {
  owner: string;
  generation: number;
  key: string;
}
const readStoredKey = (): StoredKey | null => browserStorage.get(STORAGE.FISTFUL_SETUP_KEY, null) as StoredKey | null;

/** Only a key that has just opened this person's setup is stored */
function storeKey(owner: string, { key, generation = 0 }: SetupLock): void {
  const stored = readStoredKey();
  if (stored?.key === key && stored.owner === owner && stored.generation === generation) return;
  browserStorage.set(STORAGE.FISTFUL_SETUP_KEY, { owner, generation, key });
}

function forgetKey(): void {
  // Another tab may have a newer one already
  if (!lock || readStoredKey()?.key === lock.key) browserStorage.delete(STORAGE.FISTFUL_SETUP_KEY);
  lock = null;
}

/** The key that a page of any institution has stored for this person */
async function takeStoredKey(owner: string): Promise<SetupLock | null> {
  const stored = readStoredKey();
  if (!stored) return null;
  if (stored.owner !== owner) {
    forgetKey();
    throw new OtherPersonError();
  }
  const taken = await createSetupLock(stored.key).catch(() => null);
  if (taken) taken.generation = stored.generation;
  else forgetKey();
  return taken;
}

/** Whether the next sync should open the window that gives the key */
export const needsSetupKey = (): boolean => isSetupCopyOn() && lock === null && readStoredKey() === null;

/** Whether this page has the key, which can be before the copy is on: signing in brings it along */
export const hasSetupKey = (): boolean => lock !== null;

/**
 * Wait for what fistful.app's window leaves for this page
 * @returns null when stopped, or after 10 minutes
 */
async function waitForHandover(code: string, signal: AbortSignal): Promise<HandedOver | null> {
  const handover = await createHandover(code);
  const giveUpAt = Date.now() + WINDOW_TIMEOUT_MS;
  for (let polls = 0; !signal.aborted && Date.now() < giveUpAt; polls += 1) {
    try {
      const locked = await takeHandover(handover.id);
      if (locked) return await handover.open(locked);
    } catch (error) {
      // Signed out until the user has finished in the window, or out of reach for a moment
      debugLog('No key from Fistful yet:', error);
    }
    await new Promise((resolve) => {
      setTimeout(resolve, polls < FAST_POLLS ? FAST_POLL_MS : SLOW_POLL_MS);
    });
  }
  return null;
}

/**
 * Wait for the key that fistful.app's window leaves for this page
 * @param code - The one the window was opened with
 * @returns Whether it came. Not when stopped, or after 10 minutes.
 */
export async function waitForSetupKey(code: string, signal: AbortSignal): Promise<boolean> {
  const handedOver = await waitForHandover(code, signal);
  if (!handedOver) return false;
  lock = handedOver.lock;
  return true;
}

/** What an error means for the key and the copy */
function reactTo(error: unknown): void {
  // Their setup is not this one, so they are asked first, like anybody else
  if (error instanceof OtherPersonError && !getSetupOnlyOnFistful()) turnOffSetupCopy();
  // The user started again with a new key. The next sync asks for that one
  if (error instanceof OldSetupKeyError || (error instanceof FistfulRefusedError && error.type === 'key_changed')) {
    forgetKey();
  }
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
 * Tell Fistful what this browser has uploaded so far, for every account and not
 * only the one that syncs. Another browser gets all accounts, so it would
 * upload the others again.
 * @returns What went wrong with the first account that failed, in words for the user, or null when Fistful has all of it.
 * The others are saved all the same, and none holds its turn any more.
 */
async function shareRecords(next: SharedSetup): Promise<string | null> {
  let problem: string | null = null;
  const untold = listRecords({ owner: next.owner, generation: next.lock.generation ?? 0 }).filter(
    ({ isUntold }) => isUntold,
  );
  async function shareNext(): Promise<void> {
    for (let record = untold.shift(); record; record = untold.shift()) {
      try {
        const turn = await startAccountTurn(record.institution, record.accountId, next);
        await turn?.finish();
      } catch (error) {
        debugLog('Could not save what was uploaded for an account:', error);
        problem ??= `${record.name}: ${(error as Error).message}`;
      }
    }
  }
  await Promise.all(Array.from({ length: RECORDS_AT_ONCE }, shareNext));
  return problem;
}

/**
 * Unless it is on, no setting was taken in or saved. otherHousehold: the user has
 * to say whether to go on. noMonarch: Monarch has to be open to find that out.
 * problem: what is in the way, in words for the user.
 */
export type TurnedOn = 'on' | 'otherHousehold' | 'noMonarch' | 'failed' | { problem: string };

/**
 * Turn it on, with the key that has just come
 * @param anyway - Whichever Monarch household it is from
 */
export async function turnOnSetupCopy(anyway = false): Promise<TurnedOn> {
  const key = lock;
  if (!key) return 'failed';
  isAnyHouseholdFine ||= anyway;
  return (
    (await run(async (personId): Promise<TurnedOn> => {
      // Also says which of the user's keys this is
      const accounts = await readAccountsOnFistful(key);
      if (!isAnyHouseholdFine) {
        const isKnown = await isFromThisHousehold(accounts).catch(() => null);
        if (!isKnown) return isKnown === null ? 'noMonarch' : 'otherHousehold';
      }
      // First, so that no browser ever gets an account without its record
      const problem = await shareRecords({ lock: key, owner: personId });
      if (problem) return { problem };
      await startSetupCopy(personId, key);
      storeKey(personId, key);
      return 'on';
    })) ?? 'failed'
  );
}

/** This browser sends no more transactions. What it sent stays on Fistful. */
function endUploadsHere(): void {
  endUploads().catch((error) => debugLog('Could not end sending transactions:', error));
}

/**
 * Send transactions to Fistful from now on, with the keys that its window leaves
 * for this page. They are part of the setup, so every browser of the user sends them.
 * @param code - The one the window was opened with
 * @returns Whether it is on. Not when stopped, or when the window signed in somebody else.
 */
export async function turnOnUploads(code: string, signal: AbortSignal): Promise<boolean> {
  const handedOver = await waitForHandover(code, signal);
  if (!handedOver || !isUploadKeys(handedOver.uploads)) return false;
  const connection = await getFistfulConnection().catch(() => null);
  if (!connection?.setupOwner || connection.setupOwner !== getSetupOwner()?.owner) return false;
  try {
    await allowUploads(handedOver.uploads.household);
  } catch (error) {
    debugLog('Could not start sending transactions:', error);
    return false;
  }
  storeUploadKeys(handedOver.uploads);
  return true;
}

/** Send no more transactions, from any browser */
export function turnOffUploads(): void {
  storeUploadKeys(null);
  endUploadsHere();
}

/** Stop, and leave the copy on Fistful as it is. Signing in again asks anew. */
export function turnOffSetupCopy(): void {
  if (getUploadKeys()) endUploadsHere();
  forgetSetupCopy();
  forgetUploadKeys();
  browserStorage.delete(STORAGE.FISTFUL_SETUP_OFFER_DONE);
  lock = null;
  forgetKey();
  isAnyHouseholdFine = false;
}

/** Save what changed, and take in what is new. Without the key, only what Fistful can read. */
export async function saveSetup(): Promise<boolean> {
  return (
    isFistfulEnabled() &&
    isSetupCopyOn() &&
    !isSetupMissing() &&
    (await run((personId) => updateSetupCopy(personId, lock).then(() => true))) !== null
  );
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
 * ready: this page has the newest setup, or the user keeps none on Fistful.
 * locked: the window has to give the key, or the user has to sign in there.
 * otherPerson: this browser has no setup but on Fistful, and somebody else is signed in there.
 */
export type Loaded = 'ready' | 'locked' | 'unreachable' | 'otherPerson';

/**
 * What the user has to say before a sync. otherHousehold: Monarch knows none of
 * the accounts, so they would get mapped anew in every browser. newKey: the
 * record of uploads is gone with the old key, and this browser has none.
 */
export type SyncQuestion = 'otherHousehold' | 'newKey';

/** Get the newest setup */
export async function loadSetup(): Promise<Loaded> {
  shared = null;
  if (!isSetupCopyOn()) return 'ready';
  try {
    const connection = await getFistfulConnection();
    if (!connection) forgetKey();
    // Fistful has stopped keeping setups. A browser that has its own goes on with that
    else if (!connection.setupOwner) return getSetupOnlyOnFistful() ? 'unreachable' : 'ready';
    if (!connection?.setupOwner) return 'locked';
    lock ??= await takeStoredKey(connection.setupOwner);
    if (!lock) return 'locked';
    const next = { lock, owner: connection.setupOwner };
    await updateSetupCopy(next.owner, next.lock);
    storeKey(next.owner, next.lock);
    // Not before the newest setup is here, and asked again: another browser may have started over already
    if (knowsDeletedHousehold(connection.households)) {
      forgetDeletedHousehold((await getFistfulConnection())?.households);
    }
    // Left by versions that told only of the account that synced, or because the user made a new key
    // An account that fails is tried again with the next sync
    await shareRecords(next);
    shared = next;
    return 'ready';
  } catch (error) {
    debugLog('Could not get the setup from Fistful:', error);
    reactTo(error);
    if (!isSetupCopyOn()) return 'ready';
    if (error instanceof OtherPersonError) return 'otherPerson';
    return lock ? 'unreachable' : 'locked';
  }
}

/**
 * Get the newest setup before a sync. With the copy on, no sync may start
 * without it: this browser alone can't tell what another one has uploaded.
 * @param accepted - What the user has just said yes to
 */
export async function loadSetupForSync(accepted?: SyncQuestion): Promise<Loaded | SyncQuestion> {
  isAnyHouseholdFine ||= accepted === 'otherHousehold';
  const loaded = await loadSetup();
  const next = shared;
  if (loaded !== 'ready' || !next) return loaded;
  shared = null;
  // Without an answer the sync goes on, and says itself what is wrong with Monarch
  if (!isAnyHouseholdFine && !(await isFromThisHousehold(readAccountContents()).catch(() => true))) {
    return 'otherHousehold';
  }
  if (accepted === 'newKey') acceptNewSetupKey();
  else if (hasNewSetupKey()) return 'newKey';
  shared = next;
  return 'ready';
}

/** The key opened nothing in the middle of a sync, or the user does not want the copy now */
export function dropSetupKey(): void {
  forgetKey();
  shared = null;
}

/** Whether closing the page now loses something, because this browser stores none of the setup */
const wouldLoseSetup = (): boolean =>
  getSetupOnlyOnFistful() !== null && !isSetupMissing() && (hasUnsavedSetup(true) || hasUntoldRecords(getSetupOwner()));

/** From now on, save each change of the setup a moment after it was made */
export function watchSetup(): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isWarned = false;

  async function save(): Promise<void> {
    if (!hasUnsavedSetup(lock !== null)) return;
    const isSaved = await saveSetup();
    if (isSaved) isWarned = false;
    if (isSaved || !getSetupOnlyOnFistful()) return;
    if (!isWarned) {
      // This page was open when another tab removed the setup, and has not got it back yet
      const text = isSetupMissing()
        ? "Your last change isn't synced yet. Start a sync or reopen the settings to unlock."
        : "Can't reach Fistful. Your last change isn't synced yet. Keep this page open.";
      toast.show(text, 'warning', 8000);
    }
    isWarned = true;
    clearTimeout(timer);
    timer = setTimeout(save, RETRY_MS);
  }

  onSetupChange(() => {
    clearTimeout(timer);
    if (isSetupCopyOn()) timer = setTimeout(save, SAVE_DELAY_MS);
  });
  window.addEventListener('beforeunload', (event) => {
    if (wouldLoseSetup()) event.preventDefault();
  });
}
