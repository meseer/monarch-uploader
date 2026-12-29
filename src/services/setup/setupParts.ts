/**
 * Setup Parts
 *
 * The user's setup as Fistful keeps it: in parts, so that two browsers can
 * change different things at the same time.
 *
 * Settings are readable. Everything about accounts is locked, and so are
 * category choices, because some are kept under a shop's name. The record of
 * uploaded transactions is not part of it.
 */

import { STORAGE } from '../../core/config';
import { getAllManifests } from '../../core/integrationRegistry';
import { setupStorage, type SetupOwner } from '../../core/storageAdapter';
import { UPLOAD_RECORD_FIELDS, type RecordState } from './accountRecord';
import type { IntegrationManifest } from '../../integrations/types';

export type Contents = Record<string, unknown>;

export interface Part {
  /** Such as settings-questrade. For a locked part it is locked too. */
  name: string;
  isLocked: boolean;
  contents: Contents;
}

/** What changes with every sync. Earlier copies of these are no use to anybody. */
const PROGRESS_FIELDS = new Set([
  'lastSyncDate',
  'lastSyncBalance',
  'lastSyncBalanceDate',
  'lastSyncedCreditLimit',
  'successfulSyncCount',
]);

const isRecord = (value: unknown): value is Contents =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readJson(key: string): unknown {
  try {
    return JSON.parse((setupStorage.get(key, null) as string | null) ?? 'null');
  } catch {
    return null;
  }
}

function readConfig({ storageKeys }: IntegrationManifest): Contents {
  const config = storageKeys?.config ? readJson(storageKeys.config) : null;
  return isRecord(config) ? config : {};
}

function readAccounts({ storageKeys }: IntegrationManifest): Contents[] {
  const accounts = storageKeys?.accountsList ? readJson(storageKeys.accountsList) : null;
  return Array.isArray(accounts) ? accounts.filter(isRecord) : [];
}

function accountIdOf(manifest: IntegrationManifest, account: Contents): string | null {
  const source = account[manifest.accountKeyName];
  return isRecord(source) && source.id !== undefined ? String(source.id) : null;
}

/** Settings that belong to no institution */
const GENERAL_PART = 'settings-uploader';

/** What transactions for Fistful are locked with. Once it was turned on, the value stays, and is empty when it is off. */
const UPLOADS_PART = 'uploads';

function readUploads(): Contents {
  const stored = readJson(STORAGE.FISTFUL_UPLOADS);
  return isRecord(stored) ? stored : {};
}

function readGeneral(): Contents {
  const isSharingOff = setupStorage.get(STORAGE.SYNC_SHARING_OFF, null);
  return typeof isSharingOff === 'boolean' ? { isSharingOff } : {};
}

const isEmpty = (contents: Contents): boolean => Object.keys(contents).length === 0;

/** Everything of the setup that is stored in this browser */
export function readParts(): Part[] {
  const parts: Part[] = [];
  const add = (name: string, isLocked: boolean, contents: Contents): void => {
    if (!isEmpty(contents)) parts.push({ name, isLocked, contents });
  };
  for (const manifest of getAllManifests()) {
    const { settings, categoryMappings, ...others } = readConfig(manifest);
    // Left by old versions, and never to leave this browser (ADR-010)
    delete others.auth;
    add(`settings-${manifest.id}`, false, isRecord(settings) ? settings : {});
    add(`categories-${manifest.id}`, true, isRecord(categoryMappings) ? categoryMappings : {});
    add(`others-${manifest.id}`, true, others);
    for (const account of readAccounts(manifest)) {
      const id = accountIdOf(manifest, account);
      UPLOAD_RECORD_FIELDS.forEach((field) => {
        delete account[field];
      });
      if (id !== null) add(`account-${manifest.id}-${id}`, true, account);
    }
  }
  add(GENERAL_PART, false, readGeneral());
  add(UPLOADS_PART, true, readUploads());
  return parts;
}

/** Where the setup is stored, but for the settings that belong to no institution */
export const getSetupKeys = (): string[] => [
  ...getAllManifests()
    .flatMap(({ storageKeys }) => [storageKeys?.config, storageKeys?.accountsList])
    .filter((key) => typeof key === 'string'),
  STORAGE.FISTFUL_UPLOADS,
];

const nameOf = ({ displayName, accountKeyName }: IntegrationManifest, account: Contents, id: string): string => {
  // Only for an account with an id, which is kept in here
  const source = account[accountKeyName] as Contents;
  return `${displayName}, ${String(source.nickname ?? source.displayName ?? source.name ?? id)}`;
};

export interface AccountRecord {
  institution: string;
  accountId: string;
  /** In words for the user */
  name: string;
  /** Whether this browser knows something about its uploads that Fistful does not */
  isUntold: boolean;
}

/**
 * The record of uploads of every account
 * @param whose - The record that Fistful keeps now. What was told to another one,
 * such as the one before the user made a new key, is not in it.
 */
export function listRecords(whose: SetupOwner | null): AccountRecord[] {
  return getAllManifests().flatMap((manifest) =>
    readAccounts(manifest).flatMap((account) => {
      const accountId = accountIdOf(manifest, account);
      if (accountId === null) return [];
      const uploads = Array.isArray(account.uploadedTransactions) ? (account.uploadedTransactions as unknown[]) : [];
      const state = account.uploadRecord as RecordState | undefined;
      const isSameRecord = state !== undefined && state.owner === whose?.owner && state.generation === whose.generation;
      const isUntold = isSameRecord
        ? uploads.some((upload) => !isRecord(upload) || !upload.isShared) ||
          state.toSettle.length + state.toForget.length > 0
        : uploads.length > 0;
      return [{ institution: manifest.id, accountId, name: nameOf(manifest, account, accountId), isUntold }];
    }),
  );
}

export const hasUntoldRecords = (whose: SetupOwner | null): boolean =>
  listRecords(whose).some(({ isUntold }) => isUntold);

/** What is stored about every account in this browser */
export const readAccountContents = (): Contents[] => getAllManifests().flatMap(readAccounts);

export interface Mapping {
  /** In words for the user */
  institution: string;
  monarchId: string;
  /** If the institution says so */
  currency?: string;
  /** The user can turn it off for an account, which stays mapped */
  isSyncOn: boolean;
}

/** Which accounts in Monarch this script uploads to */
export const listMappings = (): Mapping[] =>
  getAllManifests().flatMap((manifest) =>
    readAccounts(manifest).flatMap((account) => {
      const { monarchAccount } = account;
      if (!isRecord(monarchAccount) || typeof monarchAccount.id !== 'string') return [];
      const source = account[manifest.accountKeyName];
      const currency = isRecord(source) ? source.currency : undefined;
      return [
        {
          institution: manifest.displayName,
          monarchId: monarchAccount.id,
          isSyncOn: account.syncEnabled !== false,
          ...(typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? { currency } : {}),
        },
      ];
    }),
  );

/** The institution a part belongs to, if this version knows it. A newer one may keep parts for others. */
function ownerOf(name: string): { manifest: IntegrationManifest; kind: string; accountId: string } | null {
  const [kind, institution, ...rest] = name.split('-');
  const manifest = getAllManifests().find(({ id }) => id === institution);
  const isKnown = rest.length === 0 ? ['settings', 'categories', 'others'].includes(kind) : kind === 'account';
  return manifest && isKnown ? { manifest, kind, accountId: rest.join('-') } : null;
}

export const isAccountPart = (name: string): boolean => ownerOf(name)?.kind === 'account';

export const isKnownPart = (name: string): boolean =>
  name === GENERAL_PART || name === UPLOADS_PART || ownerOf(name) !== null;

/**
 * Whether the value that holds this part is there and can be read. A part the
 * user removed leaves one behind, such as an empty list. A storage that lost
 * the value does not, and then nothing was removed.
 */
export function isPlaceIntact(name: string): boolean {
  if (name === GENERAL_PART) return !isEmpty(readGeneral());
  if (name === UPLOADS_PART) return isRecord(readJson(STORAGE.FISTFUL_UPLOADS));
  const owner = ownerOf(name);
  if (!owner) return true;
  const { config, accountsList } = owner.manifest.storageKeys ?? {};
  if (owner.kind === 'account') return !!accountsList && Array.isArray(readJson(accountsList));
  return !!config && isRecord(readJson(config));
}

function writeConfig(manifest: IntegrationManifest, kind: string, contents: Contents | null): void {
  const key = manifest.storageKeys?.config;
  if (!key) return;
  const { settings, categoryMappings, auth, ...others } = readConfig(manifest);
  setupStorage.set(
    key,
    JSON.stringify({
      settings: kind === 'settings' ? (contents ?? {}) : settings,
      categoryMappings: kind === 'categories' ? (contents ?? {}) : categoryMappings,
      auth,
      ...(kind === 'others' ? contents : others),
    }),
  );
}

function writeAccount(manifest: IntegrationManifest, accountId: string, contents: Contents | null): void {
  const key = manifest.storageKeys?.accountsList;
  if (!key) return;
  const accounts = readAccounts(manifest);
  const index = accounts.findIndex((account) => accountIdOf(manifest, account) === accountId);
  if (!contents) {
    if (index !== -1) accounts.splice(index, 1);
  } else if (index === -1) {
    accounts.push(contents);
  } else {
    // The record of what was uploaded stays with the account
    const kept = UPLOAD_RECORD_FIELDS.filter((field) => field in accounts[index]).map((field) => [
      field,
      accounts[index][field],
    ]);
    accounts[index] = { ...contents, ...Object.fromEntries(kept) };
  }
  setupStorage.set(key, JSON.stringify(accounts));
}

/** @param contents - null removes it */
export function writePart(name: string, contents: Contents | null): void {
  if (name === GENERAL_PART) {
    if (typeof contents?.isSharingOff === 'boolean') setupStorage.set(STORAGE.SYNC_SHARING_OFF, contents.isSharingOff);
    return;
  }
  if (name === UPLOADS_PART) {
    setupStorage.set(STORAGE.FISTFUL_UPLOADS, JSON.stringify(contents ?? {}));
    return;
  }
  const owner = ownerOf(name);
  if (!owner) return;
  if (owner.kind === 'account') writeAccount(owner.manifest, owner.accountId, contents);
  else writeConfig(owner.manifest, owner.kind, contents);
}

/** Which institution and which of its accounts a part is about, in words for the user */
export function describePart(
  name: string,
  contents: Contents,
): { institution: string; kind: string; account: string | null } | null {
  const owner = ownerOf(name);
  if (!owner) return null;
  const { displayName, accountKeyName } = owner.manifest;
  const source = contents[accountKeyName];
  const account = isRecord(source)
    ? (source.nickname ?? source.displayName ?? source.name ?? owner.accountId)
    : owner.accountId;
  return { institution: displayName, kind: owner.kind, account: owner.kind === 'account' ? String(account) : null };
}

/** The same contents always give the same text, whatever order their fields were set in */
export function toStableText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(toStableText).join(',')}]`;
  if (!isRecord(value)) return JSON.stringify(value ?? null);
  return `{${Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${toStableText(value[key])}`)
    .join(',')}}`;
}

export const isSame = (a: unknown, b: unknown): boolean => toStableText(a) === toStableText(b);

/** Whether only the progress of syncs differs */
export function isOnlyProgress(before: Contents, after: Contents): boolean {
  // The Monarch account is stored with its balance
  const value = (contents: Contents, key: string): unknown =>
    key === 'monarchAccount' && isRecord(contents[key]) ? contents[key].id : contents[key];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].every(
    (key) => PROGRESS_FIELDS.has(key) || isSame(value(before, key), value(after, key)),
  );
}

/**
 * Put two changes of the same part together, setting by setting.
 * Where both changed the same setting, this browser's change is the later one and wins.
 * @param base - What both started from. Without it, Fistful's value wins where they differ.
 */
export function mergeContents(base: Contents | undefined, here: Contents, there: Contents): Contents {
  const merged: Contents = {};
  for (const key of new Set([...Object.keys(there), ...Object.keys(here)])) {
    const value = mergeValue(key, base, here[key], there[key]);
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

function mergeValue(key: string, base: Contents | undefined, here: unknown, there: unknown): unknown {
  if (isSame(here, there)) return here;
  // A no to sharing counts, wherever it was said
  if (!base && key === 'isSharingOff') return true;
  // Each mapping stands for itself. Anything else, such as a Monarch account, stays in one piece
  if (/mappings$/i.test(key) && isRecord(here) && isRecord(there)) {
    const before = base && (isRecord(base[key]) ? base[key] : {});
    return mergeContents(before, here, there);
  }
  if (!base) return there === undefined ? here : there;
  return isSame(base[key], here) ? there : here;
}
