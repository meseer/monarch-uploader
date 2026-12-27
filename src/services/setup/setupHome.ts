/**
 * Setup Home
 *
 * Whether the setup is stored in this browser, or only on Fistful and in the
 * memory of an open page. Removing it here comes last: everything has to be on
 * Fistful first, read back and compared.
 */

import { STORAGE } from '../../core/config';
import { browserStorage, getSetupOnlyOnFistful } from '../../core/storageAdapter';
import { debugLog } from '../../core/utils';
import { isSyncRunning } from '../common/syncLock';
import { startAccountTurn } from './accountTurn';
import {
  getDifferences,
  getSetupCopyState,
  getSetupOwner,
  hasUnsavedSetup,
  isCopyTheSame,
  isSetupCopyOn,
  keepSetupOnlyOnFistful,
} from './setupCopy';
import { hasUntoldRecords, listRecords } from './setupParts';
import { getSharedSetup, loadSetup, type Loaded } from './setupSession';

const PROBLEMS: Record<Exclude<Loaded, 'ready'>, string> = {
  locked: 'Unlock your settings first.',
  unreachable: "Can't reach Fistful. Try again later.",
  otherPerson: 'Another person is signed in to Fistful. Sign in to your account first.',
};
const SYNC_RUNNING = 'An upload is running. Try again when it is done.';
const NOT_THE_SAME = 'Settings just changed. Try again.';
const NOT_KEPT = "Couldn't remove the local copy.";
const UPDATE_NEEDED = 'Update Monarch Uploader first.';
const LEAVING = 'Cross-device sync is being turned off.';
const UNDECIDED = 'Settle the settings conflict first.';

/** Put this browser's record of uploads together with Fistful's */
async function mergeRecords(isIncluded: (record: { isUntold: boolean }) => boolean): Promise<void> {
  for (const record of listRecords(getSetupOwner()).filter(isIncluded)) {
    const turn = await startAccountTurn(record.institution, record.accountId);
    await turn?.finish();
  }
}

/** @returns What went wrong, in words for the user, or null */
async function explain(work: () => Promise<string | null>): Promise<string | null> {
  try {
    if (isSyncRunning()) return SYNC_RUNNING;
    const loaded = await loadSetup();
    return loaded === 'ready' ? await work() : PROBLEMS[loaded];
  } catch (error) {
    debugLog('Could not change where the setup is:', error);
    return error instanceof Error ? error.message : PROBLEMS.unreachable;
  }
}

let isLeaving = false;

/** While the user turns the copy off or signs out, this browser is about to need what it stores */
export async function withoutRemoval<T>(leave: () => Promise<T>): Promise<T> {
  isLeaving = true;
  try {
    return await leave();
  } finally {
    isLeaving = false;
  }
}

/**
 * Remove the setup from this browser, once Fistful is known to have all of it
 * @returns What stands in the way, in words for the user, or null when it is removed
 */
export function removeSetupHere(): Promise<string | null> {
  return explain(async () => {
    const lock = getSharedSetup()?.lock;
    if (!lock) return PROBLEMS.locked;
    if (getSetupCopyState()?.needsUpdate) return UPDATE_NEEDED;
    // This browser's choices are nowhere else until the user has decided
    if (getDifferences().length > 0) return UNDECIDED;
    await mergeRecords(({ isUntold }) => isUntold);
    if (!(await isCopyTheSame(lock))) return NOT_THE_SAME;
    // Nothing waits from here on, so no other tab can change anything in between
    if (hasUnsavedSetup(true) || hasUntoldRecords(getSetupOwner())) return NOT_THE_SAME;
    if (isSyncRunning()) return SYNC_RUNNING;
    if (isLeaving) return LEAVING;
    if (!keepSetupOnlyOnFistful()) return NOT_KEPT;
    browserStorage.delete(STORAGE.FISTFUL_SETUP_PROOF);
    return null;
  });
}

/**
 * To be called once the setup was saved: nothing of it stays stored in this
 * browser. Whatever stands in the way is over by one of the next syncs.
 */
export async function removeSetupOnceSaved(): Promise<void> {
  if (!isSetupCopyOn() || getSetupOnlyOnFistful()) return;
  const problem = await removeSetupHere();
  if (problem) debugLog('The setup stays stored in this browser for now:', problem);
}

/**
 * Get what the user's other browsers have uploaded, before this one goes on
 * without Fistful. Otherwise it would upload that again.
 * @returns What stands in the way, in words for the user, or null when it is done
 */
export const completeRecords = (): Promise<string | null> =>
  explain(async () => {
    await mergeRecords(() => true);
    return null;
  });
