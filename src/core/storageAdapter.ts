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

function createSetupStorage(): StorageAdapter {
  const stored = createGMStorageAdapter();
  return {
    ...stored,
    set(key: string, value: unknown): void {
      stored.set(key, value);
      setupListener();
    },
    delete(key: string): void {
      stored.delete(key);
      setupListener();
    },
  };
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

