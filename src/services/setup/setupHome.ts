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
import { getFistfulConnection } from '../fistful';
import { startAccountTurn } from './accountTurn';
import { getSetupCopyState, getSetupOwner, hasUnsavedSetup, isCopyTheSame, keepSetupOnlyOnFistful } from './setupCopy';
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
const NO_RECOVERY_CODE = 'Create a recovery code on fistful.app first.';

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

/**
 * Remove the setup from this browser, once Fistful is known to have all of it
 * @returns What stands in the way, in words for the user, or null when it is removed
 */
export function removeSetupHere(): Promise<string | null> {
  return explain(async () => {
    const lock = getSharedSetup()?.lock;
    if (!lock) return PROBLEMS.locked;
    if (getSetupCopyState()?.needsUpdate) return UPDATE_NEEDED;
    if (!(await getFistfulConnection())?.hasRecoveryCode) return NO_RECOVERY_CODE;
    await mergeRecords(({ isUntold }) => isUntold);
    if (!(await isCopyTheSame(lock))) return NOT_THE_SAME;
    // Nothing waits from here on, so no other tab can change anything in between
    if (hasUnsavedSetup(true) || hasUntoldRecords(getSetupOwner())) return NOT_THE_SAME;
    if (isSyncRunning()) return SYNC_RUNNING;
    if (!keepSetupOnlyOnFistful()) return NOT_KEPT;
    browserStorage.delete(STORAGE.FISTFUL_SETUP_PROOF);
    return null;
  });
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

// ── When to offer it ────────────────────────────────────────

const ENOUGH_SYNCS = 5;
const ENOUGH_DAYS = 14;

interface Proof {
  owner: string;
  /** ISO time of the first sync that counts */
  since: string;
  /** After this many syncs in a row, Fistful had the same as this browser */
  syncs: number;
  isAsked?: boolean;
}

const readProof = (): Proof | null => browserStorage.get(STORAGE.FISTFUL_SETUP_PROOF, null) as Proof | null;

/** After a sync: compare what another browser would get now with what is here. No error in here reaches anybody. */
export async function countProof(): Promise<void> {
  const shared = getSharedSetup();
  if (!shared || getSetupOnlyOnFistful()) return;
  try {
    const isSame = await isCopyTheSame(shared.lock);
    if (!isSame) debugLog('The setup on Fistful is not the same as here, so the count starts again');
    const before = readProof();
    const proof =
      isSame && before?.owner === shared.owner
        ? before
        : { owner: shared.owner, since: new Date().toISOString(), syncs: 0 };
    browserStorage.set(STORAGE.FISTFUL_SETUP_PROOF, { ...proof, syncs: isSame ? proof.syncs + 1 : 0 });
  } catch (error) {
    debugLog('Could not compare the setup with the one on Fistful:', error);
  }
}

/** Whether to ask, once, if this browser should stop storing the setup */
export async function shouldOfferRemoval(): Promise<boolean> {
  const proof = readProof();
  const shared = getSharedSetup();
  if (!proof || proof.isAsked || proof.owner !== shared?.owner || proof.syncs < ENOUGH_SYNCS) return false;
  if (Date.now() - Date.parse(proof.since) < ENOUGH_DAYS * 24 * 60 * 60 * 1000) return false;
  const connection = await getFistfulConnection().catch(() => null);
  return connection?.hasRecoveryCode === true;
}

export function finishRemovalOffer(): void {
  const proof = readProof();
  if (proof) browserStorage.set(STORAGE.FISTFUL_SETUP_PROOF, { ...proof, isAsked: true });
}
