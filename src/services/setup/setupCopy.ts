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
import {
  browserStorage,
  dropSetupInMemory,
  getSetupOnlyOnFistful,
  moveSetupToMemory,
  moveSetupToStorage,
  type SetupOwner,
} from '../../core/storageAdapter';
import { partPlace, type SetupLock } from './setupLock';
import {
  getSetupKeys,
  isAccountPart,
  isKnownPart,
  isOnlyProgress,
  isPlaceIntact,
  isSame,
  mergeContents,
  readParts,
  writePart,
  type Contents,
  type Part,
} from './setupParts';

/** The shape of the contents that this version writes. It leaves parts in a newer one alone. */
const FORMAT = 1;
const MOST_CHANGES_PER_SAVE = 100;
/** Raised when this version keeps a part that earlier ones left out, so that a browser asks for everything once more */
const PARTS_VERSION = 2;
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
  /** Whose copy it is. Somebody else who signs in here has their own. */
  personId: string;
  revision: number;
  /** Which `PARTS_VERSION` took in everything up to the revision */
  partsVersion?: number;
  generation: number;
  /** By the id that Fistful has for them */
  parts: Record<string, AgreedPart>;
  /** Parts in a newer shape. Only an update helps. */
  newer?: string[];
  savedAt?: string;
  /** Kept until the user has said whose choices to use, because this browser's are nowhere else by then */
  differences?: Difference[];
}

/** Where this browser and Fistful had made different choices, before they met for the first time. Fistful's are used. */
export interface Difference {
  /** The part they are in */
  name: string;
  theirs: Contents;
  /** The same part, with this browser's choices */
  mine: Contents;
}

/** Somebody else signed in to Fistful in this browser. Nothing was sent. */
export class OtherPersonError extends Error {
  constructor() {
    super('Another person is signed in to Fistful');
    this.name = 'OtherPersonError';
  }
}

/** The key opens nothing on Fistful any more: the user made a new one */
export class OldSetupKeyError extends Error {
  constructor() {
    super('The setup is locked with another key');
    this.name = 'OldSetupKeyError';
  }
}

const startOver = (personId: string): Agreement => ({
  personId,
  revision: 0,
  partsVersion: PARTS_VERSION,
  generation: 0,
  parts: {},
});

/** It holds the whole setup, so it is stored in this browser only if the setup is */
let agreementInMemory: Agreement | null = null;

function readAgreement(): Agreement | null {
  const only = getSetupOnlyOnFistful();
  if (!only) return browserStorage.get(STORAGE.FISTFUL_SETUP_COPY, null) as Agreement | null;
  return agreementInMemory?.personId === only.owner ? structuredClone(agreementInMemory) : startOver(only.owner);
}

function writeAgreement(agreement: Agreement): void {
  if (!getSetupOnlyOnFistful()) browserStorage.set(STORAGE.FISTFUL_SETUP_COPY, agreement);
  else agreementInMemory = structuredClone(agreement);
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

/** Whose setup this browser has, and which of their keys it was locked with last */
export function getSetupOwner(): SetupOwner | null {
  const agreement = readAgreement();
  return agreement && { owner: agreement.personId, generation: agreement.generation };
}

/** The copy on Fistful stays, and this browser goes on alone */
export function forgetSetupCopy(): void {
  browserStorage.delete(STORAGE.FISTFUL_SETUP_COPY);
  if (!getSetupOnlyOnFistful()) return;
  agreementInMemory = null;
  dropSetupInMemory();
}

/** Whether the setup is only on Fistful, and this page has not loaded it yet */
export const isSetupMissing = (): boolean => getSetupOnlyOnFistful() !== null && readAgreement()?.revision === 0;

/**
 * Remove the setup from this browser. Fistful has to have all of it, and this page goes on with what it has.
 * @returns Whether it is removed. Not when this browser fails to store where the setup is.
 */
export function keepSetupOnlyOnFistful(): boolean {
  const agreement = readAgreement();
  if (!agreement || getSetupOnlyOnFistful()) return false;
  if (!moveSetupToMemory({ owner: agreement.personId, generation: agreement.generation }, getSetupKeys())) return false;
  agreementInMemory = structuredClone(agreement);
  browserStorage.delete(STORAGE.FISTFUL_SETUP_COPY);
  return true;
}

/**
 * Whether the user made a new key since this browser last had the setup. The
 * record of uploads was locked with the old one, and this browser has no other.
 */
export function hasNewSetupKey(): boolean {
  const only = getSetupOnlyOnFistful();
  return only !== null && (readAgreement()?.generation ?? only.generation) !== only.generation;
}

export function acceptNewSetupKey(): void {
  const agreement = readAgreement();
  if (agreement && getSetupOnlyOnFistful()) {
    browserStorage.set(STORAGE.FISTFUL_SETUP_ONLY, { owner: agreement.personId, generation: agreement.generation });
  }
}

/** Store the setup in this browser again, beside the copy on Fistful */
export function keepSetupHereToo(): void {
  const agreement = readAgreement();
  if (!agreement || !getSetupOnlyOnFistful() || isSetupMissing()) return;
  browserStorage.set(STORAGE.FISTFUL_SETUP_COPY, agreement);
  moveSetupToStorage();
  agreementInMemory = null;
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
  return (
    here.length !== agreed.length ||
    agreed.some(({ name, contents }) => !isSame(contentsHere.get(name) ?? null, contents))
  );
}

/**
 * Forget what was agreed for parts whose place in this browser is gone, so that
 * they come back from Fistful. Otherwise they would look removed, and would go
 * in every browser.
 */
function dropLostParts(agreement: Agreement): boolean {
  const lost = Object.keys(agreement.parts).filter(
    (id) => agreement.parts[id].contents !== null && !isPlaceIntact(agreement.parts[id].name),
  );
  lost.forEach((id) => {
    delete agreement.parts[id];
  });
  if (lost.length > 0) agreement.revision = 0;
  return lost.length > 0;
}

/** Look for lost values. To be called before anything else on the page writes, because that would hide them. */
export function noticeLostSetup(): void {
  const agreement = readAgreement();
  if (agreement && dropLostParts(agreement)) writeAgreement(agreement);
}

/** Fistful's parts, opened. Those this version can't place or read are left out. */
async function openParts(
  stored: StoredPart[],
  agreement: Agreement,
  lock: SetupLock | null,
): Promise<Array<AgreedPart & { id: string }>> {
  const opened: Array<AgreedPart & { id: string }> = [];
  const newer = new Set(agreement.newer);
  for (const { id, version, format, open, locked } of stored) {
    if (format > FORMAT) {
      newer.add(id);
    } else if (open !== undefined) {
      opened.push({ id, name: id, version, contents: JSON.parse(open) as Contents });
    } else if (locked === undefined) {
      const name = agreement.parts[id]?.name;
      if (name) opened.push({ id, name, version, contents: null });
    } else if (lock) {
      const { name, contents } = (await lock.open(partPlace(id, format), locked).catch(() => {
        throw new OldSetupKeyError();
      })) as { name: string; contents: Contents };
      opened.push({ id, name, version, contents });
    }
  }
  agreement.newer = [...newer];
  return opened.filter(({ name }) => isKnownPart(name));
}

/** An answer with everything doesn't mention what was removed, so what was agreed on and is not in there is gone */
function findRemoved(
  stored: StoredPart[],
  agreement: Agreement,
  lock: SetupLock | null,
): Array<AgreedPart & { id: string }> {
  const there = new Set(stored.map(({ id }) => id));
  return Object.entries(agreement.parts)
    .filter(([id, { name, contents }]) => contents !== null && !there.has(id) && (lock || id === name))
    .map(([id, { name }]) => ({ id, name, version: 0, contents: null }));
}

/**
 * Take in what is new on Fistful. Nothing in here waits, so nobody can change the setup meanwhile.
 * @returns Where this browser had chosen something else, for parts that were never the same before
 */
function takeIn(agreement: Agreement, incoming: Array<AgreedPart & { id: string }>): Difference[] {
  const differences: Difference[] = [];
  const here = new Map(readParts().map(({ name, contents }) => [name, contents]));
  for (const { id, name, version, contents: there } of incoming) {
    const before = agreement.parts[id]?.contents;
    const mine = here.get(name) ?? null;
    let result = there;
    if (mine && there) {
      const theirs = mergeContents(before ?? undefined, mine, there);
      result = theirs;
      const withMine = mergeContents(undefined, there, mine);
      if (!before && !isOnlyProgress(theirs, withMine)) differences.push({ name, theirs, mine: withMine });
    }
    // Removed on one side: that counts, unless the other side changed it since
    else if (mine && !(before && isSame(before, mine))) result = mine;
    else if (there && before && !isSame(before, there)) result = there;
    else if (there && before) result = null;
    if (!isSame(result, mine)) writePart(name, result);
    agreement.parts[id] = { name, version, contents: there };
  }
  return differences;
}

/** What this browser has that Fistful has not */
async function collectChanges(
  agreement: Agreement,
  here: Part[],
  lock: SetupLock | null,
): Promise<Array<{ change: PartChange; part: AgreedPart }>> {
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
        ...(isLocked && lock
          ? { locked: await lock.lock(partPlace(id, FORMAT), { name, contents }) }
          : { open: JSON.stringify(contents) }),
        ...(before?.contents && isOnlyProgress(before.contents, contents) ? { keepOld: false } : {}),
      },
      part: { name, version: 0, contents },
    });
  }
  for (const [id, before] of Object.entries(agreement.parts)) {
    const isReadable = id === before.name;
    if (
      before.contents === null ||
      seen.has(id) ||
      newer.has(id) ||
      (!isReadable && !lock) ||
      !isPlaceIntact(before.name)
    ) {
      continue;
    }
    changes.push({ change: { id, replaces: before.version, format: FORMAT }, part: { ...before, contents: null } });
  }
  return changes.slice(0, MOST_CHANGES_PER_SAVE);
}

/** What an old key locks must not be saved beside what the new one locked */
function checkGeneration(lock: SetupLock, generation: number): void {
  lock.generation ??= generation;
  if (lock.generation !== generation) throw new OldSetupKeyError();
}

async function exchange(personId: string, lock: SetupLock | null): Promise<void> {
  for (let round = 0; round < MOST_ROUNDS; round += 1) {
    const agreement = readAgreement();
    if (!agreement) return;
    if (agreement.personId !== personId) throw new OtherPersonError();
    dropLostParts(agreement);
    // Without the key the new part stays closed, so it is asked for again then
    const isUpToDate = agreement.partsVersion === PARTS_VERSION;

    const since = isUpToDate ? agreement.revision : 0;
    const stored = await readStoredSetup(since);
    if (lock) checkGeneration(lock, stored.generation);
    if (stored.generation !== agreement.generation) {
      // The locked parts of the old key are gone from Fistful
      agreement.parts = Object.fromEntries(Object.entries(agreement.parts).filter(([id, { name }]) => id === name));
      agreement.generation = stored.generation;
    }
    const incoming = await openParts(stored.parts, agreement, lock);
    if (since === 0) incoming.push(...findRemoved(stored.parts, agreement, lock));
    // Turned off meanwhile
    if (!readAgreement()) return;
    const known = agreement.differences ?? [];
    agreement.differences = [
      ...known,
      ...takeIn(agreement, incoming).filter(({ name }) => !known.some((one) => one.name === name)),
    ];
    // Without the key some of it was left out, so it has to be asked for again
    if (lock) Object.assign(agreement, { revision: stored.revision, partsVersion: PARTS_VERSION });
    // Before anything waits: what was taken in has replaced this browser's choices
    writeAgreement(agreement);

    const here = readParts();
    const changes = await collectChanges(agreement, here, lock);
    if (!readAgreement()) return;
    if (changes.length === 0) {
      agreement.savedAt = new Date().toISOString();
      writeAgreement(agreement);
      return;
    }

    const result = await saveStoredSetup(
      crypto.randomUUID(),
      agreement.generation,
      changes.map(({ change }) => change),
    );
    if (!readAgreement()) return;
    for (const { change, part } of changes) {
      if (result.saved.includes(change.id)) agreement.parts[change.id] = { ...part, version: result.revision };
    }
    // Otherwise somebody else saved in between, and the next round takes that in
    if (lock && result.revision === stored.revision + 1) agreement.revision = result.revision;
    // It should have been taken in already. Asking for everything ends the disagreement
    if (result.changed.some(({ version }) => version <= stored.revision)) agreement.revision = 0;
    writeAgreement(agreement);
  }
  throw new Error('The setup kept changing on both sides');
}

/** One at a time, so that two never work from the same agreement */
let working: Promise<unknown> = Promise.resolve();

/**
 * Bring both to the same state: take in what is new on Fistful, then save what
 * is new here. Without the key, only what Fistful can read.
 * @throws When Fistful can't be reached or refuses, the key is an old one, or somebody else is signed in. What was not saved is found again the next time.
 */
export function updateSetupCopy(personId: string, lock: SetupLock | null): Promise<void> {
  const next = working.catch(() => undefined).then(() => exchange(personId, lock));
  working = next;
  return next;
}

/** Turn it on. The setup of this browser and an earlier copy are put together. */
export function startSetupCopy(personId: string, lock: SetupLock): Promise<void> {
  if (readAgreement()?.personId !== personId) writeAgreement(startOver(personId));
  return updateSetupCopy(personId, lock);
}

/**
 * Whether a browser that gets the setup from Fistful now would have the same as this one
 * @throws When Fistful can't be reached, or the key is an old one
 */
export async function isCopyTheSame(lock: SetupLock): Promise<boolean> {
  const { parts, generation } = await readStoredSetup(0);
  checkGeneration(lock, generation);
  const there = new Map((await openParts(parts, startOver(''), lock)).map(({ name, contents }) => [name, contents]));
  const here = readParts();
  return here.length === there.size && here.every(({ name, contents }) => isSame(there.get(name) ?? null, contents));
}

/** Whether another browser has saved a setup already */
export async function isSetupOnFistful(): Promise<boolean> {
  return (await readStoredSetup(0)).parts.some(({ open, locked }) => open !== undefined || locked !== undefined);
}

/** The accounts in the copy on Fistful, without taking anything in */
export async function readAccountsOnFistful(lock: SetupLock): Promise<Contents[]> {
  const { parts, generation } = await readStoredSetup(0);
  checkGeneration(lock, generation);
  return (await openParts(parts, startOver(''), lock)).flatMap(({ name, contents }) =>
    isAccountPart(name) && contents ? [contents] : [],
  );
}

/** Where the user still has to say whose choices to use */
export const getDifferences = (): Difference[] => readAgreement()?.differences ?? [];

/**
 * The user has decided about the differences
 * @param useMine - This browser's choices after all. They count everywhere once they are saved.
 */
export function settleDifferences(useMine: boolean): void {
  const agreement = readAgreement();
  if (!agreement) return;
  if (useMine) {
    const here = new Map(readParts().map(({ name, contents }) => [name, contents]));
    // What changed since, such as the date of the last sync, stays
    getDifferences().forEach(({ name, theirs, mine }) =>
      writePart(name, mergeContents(theirs, mine, here.get(name) ?? theirs)),
    );
  }
  writeAgreement({ ...agreement, differences: [] });
}
