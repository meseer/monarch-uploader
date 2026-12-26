/**
 * Setup Copy
 *
 * Keeps the user's setup on Fistful in step with the one in this browser.
 * What both agreed on last is remembered with its versions. A change on either
 * side is told from that, and both are put together setting by setting.
 *
 * Only somebody who turned it on has a copy. Syncing to Monarch never depends on it.
 */

import { readStoredSetup, saveStoredSetup, type PartChange, type StoredPart } from '../../api/fistfulSetup';
import { STORAGE } from '../../core/config';
import { browserStorage } from '../../core/storageAdapter';
import type { SetupLock } from './setupLock';
import {
  isKnownPart, isOnlyProgress, isSame, mergeContents, readParts, writePart, type Contents, type Part,
} from './setupParts';

/** The shape of the contents that this version writes. It leaves parts in a newer one alone. */
const FORMAT = 1;
const MOST_CHANGES_PER_SAVE = 100;
/** Each round takes in what somebody else saved in between */
const MOST_ROUNDS = 5;

interface AgreedPart {
  name: string;
  version: number;
  /** null: it was removed */
  contents: Contents | null;
}

/** What this browser and Fistful agreed on last */
interface Agreement {
  /** Which connection it was made with. Another one may be somebody else's. */
  browserId: string;
  revision: number;
  generation: number;
  /** By the id that Fistful has for them */
  parts: Record<string, AgreedPart>;
  /** Parts in a newer shape. Only an update helps. */
  newer?: string[];
  savedAt?: string;
}

const startOver = (browserId: string): Agreement => ({
  browserId, revision: 0, generation: 0, parts: {},
});

function readAgreement(): Agreement | null {
  return browserStorage.get(STORAGE.FISTFUL_SETUP_COPY, null) as Agreement | null;
}

function writeAgreement(agreement: Agreement): void {
  browserStorage.set(STORAGE.FISTFUL_SETUP_COPY, agreement);
}

export const isSetupCopyOn = (): boolean => readAgreement() !== null;

export interface SetupCopyState {
  /** ISO time at which both were the same last, if ever */
  savedAt?: string;
  needsUpdate: boolean;
}

export function getSetupCopyState(): SetupCopyState | null {
  const agreement = readAgreement();
  if (!agreement) return null;
  return {
    ...(agreement.savedAt ? { savedAt: agreement.savedAt } : {}),
    needsUpdate: (agreement.newer ?? []).length > 0,
  };
}

/** The copy on Fistful stays, and this browser goes on alone */
export function forgetSetupCopy(): void {
  browserStorage.delete(STORAGE.FISTFUL_SETUP_COPY);
}

/**
 * Whether something in this browser is not on Fistful yet
 * @param withLocked - Count what can only be saved with the key as well
 */
export function hasUnsavedSetup(withLocked: boolean): boolean {
  const agreement = readAgreement();
  if (!agreement) return false;
  const agreed = Object.entries(agreement.parts)
    .filter(([id, { name, contents }]) => contents !== null && (withLocked || id === name))
    .map(([, { name, contents }]) => ({ name, contents }));
  const here = readParts().filter(({ isLocked }) => withLocked || !isLocked);
  const contentsHere = new Map(here.map(({ name, contents }) => [name, contents]));
  return here.length !== agreed.length || agreed.some(({ name, contents }) => !isSame(contentsHere.get(name) ?? null, contents));
}

/** Fistful's parts, opened. Those this version can't place or read are left out. */
async function openParts(stored: StoredPart[], agreement: Agreement, lock: SetupLock | null): Promise<Array<AgreedPart & { id: string }>> {
  const opened: Array<AgreedPart & { id: string }> = [];
  const newer = new Set(agreement.newer);
  for (const {
    id, version, format, open, locked,
  } of stored) {
    if (format > FORMAT) {
      newer.add(id);
    } else if (open !== undefined) {
      opened.push({ id, name: id, version, contents: JSON.parse(open) as Contents });
    } else if (locked === undefined) {
      const name = agreement.parts[id]?.name;
      if (name) opened.push({ id, name, version, contents: null });
    } else if (lock) {
      const { name, contents } = await lock.open(id, locked) as { name: string; contents: Contents };
      opened.push({ id, name, version, contents });
    }
  }
  agreement.newer = [...newer];
  return opened.filter(({ name }) => isKnownPart(name));
}

/** Take in what is new on Fistful. Nothing in here waits, so nobody can change the setup meanwhile. */
function takeIn(agreement: Agreement, incoming: Array<AgreedPart & { id: string }>): void {
  const here = new Map(readParts().map(({ name, contents }) => [name, contents]));
  for (const { id, name, version, contents: there } of incoming) {
    const before = agreement.parts[id]?.contents;
    const mine = here.get(name) ?? null;
    let result = there;
    if (mine && there) result = mergeContents(before ?? undefined, mine, there);
    // Removed on one side: that counts, unless the other side changed it since
    else if (mine && !(before && isSame(before, mine))) result = mine;
    else if (there && before && !isSame(before, there)) result = there;
    else if (there && before) result = null;
    if (!isSame(result, mine)) writePart(name, result);
    agreement.parts[id] = { name, version, contents: there };
  }
}

/** What this browser has that Fistful has not */
async function collectChanges(agreement: Agreement, here: Part[], lock: SetupLock | null): Promise<Array<{ change: PartChange; part: AgreedPart }>> {
  const changes: Array<{ change: PartChange; part: AgreedPart }> = [];
  const newer = new Set(agreement.newer);
  const seen = new Set<string>();
  for (const { name, isLocked, contents } of here) {
    if (isLocked && !lock) continue;
    const id = isLocked && lock ? await lock.nameFor(name) : name;
    seen.add(id);
    const before = agreement.parts[id];
    if (newer.has(id) || isSame(before?.contents ?? null, contents)) continue;
    changes.push({
      change: {
        id,
        replaces: before?.version ?? 0,
        format: FORMAT,
        ...(isLocked && lock ? { locked: await lock.lock(id, { name, contents }) } : { open: JSON.stringify(contents) }),
        ...(before?.contents && isOnlyProgress(before.contents, contents) ? { keepOld: false } : {}),
      },
      part: { name, version: 0, contents },
    });
  }
  for (const [id, before] of Object.entries(agreement.parts)) {
    const isReadable = id === before.name;
    if (before.contents === null || seen.has(id) || newer.has(id) || (!isReadable && !lock)) continue;
    changes.push({ change: { id, replaces: before.version, format: FORMAT }, part: { ...before, contents: null } });
  }
  return changes.slice(0, MOST_CHANGES_PER_SAVE);
}

async function exchange(browserId: string, lock: SetupLock | null): Promise<void> {
  for (let round = 0; round < MOST_ROUNDS; round += 1) {
    let agreement = readAgreement();
    if (!agreement) return;
    if (agreement.browserId !== browserId) agreement = startOver(browserId);

    const stored = await readStoredSetup(agreement.revision);
    if (stored.generation !== agreement.generation) {
      // The locked parts of the old key are gone from Fistful
      agreement.parts = Object.fromEntries(Object.entries(agreement.parts).filter(([id, { name }]) => id === name));
      agreement.generation = stored.generation;
    }
    takeIn(agreement, await openParts(stored.parts, agreement, lock));
    // Without the key some of it was left out, so it has to be asked for again
    if (lock) agreement.revision = stored.revision;

    const here = readParts();
    const changes = await collectChanges(agreement, here, lock);
    // Turned off meanwhile
    if (!readAgreement()) return;
    if (changes.length === 0) {
      agreement.savedAt = new Date().toISOString();
      writeAgreement(agreement);
      return;
    }
    writeAgreement(agreement);

    const result = await saveStoredSetup(crypto.randomUUID(), agreement.generation, changes.map(({ change }) => change));
    if (!readAgreement()) return;
    for (const { change, part } of changes) {
      if (result.saved.includes(change.id)) agreement.parts[change.id] = { ...part, version: result.revision };
    }
    // Otherwise somebody else saved in between, and the next round takes that in
    if (lock && result.revision === stored.revision + 1) agreement.revision = result.revision;
    writeAgreement(agreement);
  }
  throw new Error('The setup kept changing on both sides');
}

/** One at a time, so that two never work from the same agreement */
let working: Promise<void> = Promise.resolve();

/**
 * Bring both to the same state: take in what is new on Fistful, then save what
 * is new here. Without the key, only what Fistful can read.
 * @throws When Fistful can't be reached or refuses. What was not saved is found again the next time.
 */
export function updateSetupCopy(browserId: string, lock: SetupLock | null): Promise<void> {
  const next = working.catch(() => undefined).then(() => exchange(browserId, lock));
  working = next;
  return next;
}

/** Turn it on. The setup of this browser and an earlier copy are put together. */
export function startSetupCopy(browserId: string, lock: SetupLock): Promise<void> {
  if (!readAgreement()) writeAgreement(startOver(browserId));
  return updateSetupCopy(browserId, lock);
}
