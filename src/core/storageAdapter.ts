/**
 * Storage Adapter
 *
 * Abstracts storage operations behind a common interface.
 * The default implementation wraps Tampermonkey's GM_getValue/GM_setValue/etc.
 * Alternative implementations can be created for other environments
 * (e.g., localStorage, IndexedDB, native mobile storage).
 *
 * @module core/storageAdapter
 */

import { STORAGE } from './config';

// ============================================================
// Canonical interface definition
// ============================================================

export interface StorageAdapter {
  get(key: string, defaultValue?: unknown): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  listKeys(): string[];
}

// ============================================================
// Implementations
// ============================================================

/**
 * Create a storage adapter backed by Tampermonkey's GM_* APIs.
 *
 * This is the default adapter used in the userscript environment.
 * All GM_* calls are centralized here so that integration modules
 * and other code never reference GM_* functions directly.
 */
function createGMStorageAdapter(): StorageAdapter {
  return {
    get(key: string, defaultValue?: unknown): unknown {
      return GM_getValue(key, defaultValue);
    },

    set(key: string, value: unknown): void {
      // GM_setValue stores any JSON-serializable value; the adapter accepts
      // unknown so callers need not import Tampermonkey's types.
      GM_setValue(key, value as Tampermonkey.StorageValue);
    },

    delete(key: string): void {
      GM_deleteValue(key);
    },

    listKeys(): string[] {
      return GM_listValues();
    },
  };
}

let setupListener: () => void = () => {};

/** @param listener - Runs after each write to the setup. There is one. */
export function onSetupChange(listener: () => void): void {
  setupListener = listener;
}

/** The setup's values while none of them are stored in this browser. Gone when the page closes. */
const inMemory = new Map<string, unknown>();

/** Whose setup it is, and which of their keys it is locked with */
export interface SetupOwner {
  owner: string;
  /** Goes up when the user makes a new key. The record of uploads is gone then. */
  generation: number;
}

/** null when the setup is stored here. Another tab can change it any time. */
export function getSetupOnlyOnFistful(): SetupOwner | null {
  const whose = GM_getValue(STORAGE.FISTFUL_SETUP_ONLY, null) as Partial<SetupOwner> | null;
  return typeof whose?.owner === 'string' && typeof whose.generation === 'number' ? (whose as SetupOwner) : null;
}

function createSetupStorage(): StorageAdapter {
  const stored = createGMStorageAdapter();
  // A no to sharing has to count before the setup is there
  const isKeptInMemory = (key: string): boolean => key !== STORAGE.SYNC_SHARING_OFF && getSetupOnlyOnFistful() !== null;
  return {
    get(key: string, defaultValue?: unknown): unknown {
      if (!isKeptInMemory(key)) return stored.get(key, defaultValue);
      return inMemory.has(key) ? inMemory.get(key) : defaultValue;
    },
    set(key: string, value: unknown): void {
      if (isKeptInMemory(key)) inMemory.set(key, value);
      else stored.set(key, value);
      setupListener();
    },
    delete(key: string): void {
      inMemory.delete(key);
      stored.delete(key);
      setupListener();
    },
    listKeys: () => [...new Set([...stored.listKeys(), ...inMemory.keys()])],
  };
}

/**
 * Stop storing these values in this browser. They stay in this page's memory.
 * @returns false when the browser did not store that it is so. Then nothing has changed.
 */
export function moveSetupToMemory(whose: SetupOwner, keys: string[]): boolean {
  const stored = createGMStorageAdapter();
  inMemory.clear();
  keys.forEach((key) => {
    const value = stored.get(key);
    if (value !== undefined) inMemory.set(key, value);
  });
  // First, so that a page closed right here finds a setup to load, and not a part of one
  stored.set(STORAGE.FISTFUL_SETUP_ONLY, whose);
  // A storage that did not take it would leave a browser that looks like a new one
  const kept = getSetupOnlyOnFistful();
  if (kept?.owner !== whose.owner || kept.generation !== whose.generation) {
    dropSetupInMemory();
    return false;
  }
  keys.forEach((key) => stored.delete(key));
  return true;
}

/** Store the setup in this browser again */
export function moveSetupToStorage(): void {
  const stored = createGMStorageAdapter();
  inMemory.forEach((value, key) => stored.set(key, value));
  stored.delete(STORAGE.FISTFUL_SETUP_ONLY);
  inMemory.clear();
}

/** Forget the setup here. This browser is then like a new one. */
export function dropSetupInMemory(): void {
  inMemory.clear();
  GM_deleteValue(STORAGE.FISTFUL_SETUP_ONLY);
}

/**
 * The user's setup: accounts, mappings, settings, and what was uploaded already.
 * It could move to another browser as a whole.
 */
export const setupStorage: StorageAdapter = createSetupStorage();

/**
 * What belongs to this browser alone and is never part of the setup, such as
 * Monarch's request token, the sync lock and the log level.
 */
export const browserStorage: StorageAdapter = createGMStorageAdapter();

/**
 * Create an in-memory storage adapter for testing purposes.
 *
 * All data is stored in a plain object and lost when the adapter
 * is garbage-collected. Useful for unit tests.
 */
export function createMemoryStorageAdapter(initialData: Record<string, unknown> = {}): StorageAdapter {
  const store: Record<string, unknown> = { ...initialData };

  return {
    get(key: string, defaultValue?: unknown): unknown {
      return key in store ? store[key] : defaultValue;
    },

    set(key: string, value: unknown): void {
      store[key] = value;
    },

    delete(key: string): void {
      delete store[key];
    },

    listKeys(): string[] {
      return Object.keys(store);
    },
  };
}
