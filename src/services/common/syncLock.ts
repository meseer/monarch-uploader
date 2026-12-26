/**
 * Per-Account Sync Lock
 *
 * A sync reads the account's dedup store (`uploadedTransactions`) when it starts
 * and records the newly uploaded IDs when its upload finishes. Two syncs of the
 * same account that overlap — from two tabs, or from two click handlers that
 * both resume once a Monarch login completes — both see the same store, both
 * upload the same new transactions, and Monarch ends up with duplicates.
 *
 * The lock lives in userscript storage, which every tab running this script
 * shares. GM_getValue/GM_setValue are synchronous, so acquiring is atomic within
 * a tab. Across tabs a near-simultaneous start can still race; the lock closes
 * the realistic windows (a second tab, a repeated click), not every theoretical
 * one. Separately installed copies of the script have separate storage — and
 * separate dedup stores — so no lock can coordinate them.
 *
 * @module services/common/syncLock
 */

import { debugLog } from '../../core/utils';
import { browserStorage } from '../../core/storageAdapter';

/**
 * How often a running sync refreshes its lock.
 */
export const SYNC_LOCK_REFRESH_MS = 30 * 1000;

/**
 * How long a lock is honoured after its last refresh.
 *
 * A running sync refreshes its lock every SYNC_LOCK_REFRESH_MS, however long the
 * sync takes (waiting for Monarch to process an import alone can take 10
 * minutes). A lock that stops being refreshed was left behind: by a crashed tab,
 * or by a reload whose `pagehide` release never reached storage. Chrome runs
 * timers in a hidden tab as rarely as once a minute, so the TTL leaves room for
 * a few missed refreshes before a live sync's lock could be taken over.
 */
export const SYNC_LOCK_TTL_MS = 3 * 60 * 1000;

interface SyncLockRecord {
  token: string;
  acquiredAt: number;
  /** Last refresh; absent in locks written before refreshing existed. */
  refreshedAt?: number;
}

/** Handle for a held lock */
export interface SyncLock {
  /** Release the lock. Safe to call more than once. */
  release(): void;
}

/**
 * Storage key for an account's lock, following `{integration}_{purpose}_{suffix}`.
 */
function getLockKey(integrationId: string, accountId: string): string {
  return `${integrationId}_sync_lock_${accountId}`;
}

/**
 * Read a lock record, treating anything unreadable as no lock.
 */
function readLock(key: string): SyncLockRecord | null {
  const raw = browserStorage.get(key, null) as string | null;
  if (!raw) return null;

  try {
    const record = JSON.parse(raw) as Partial<SyncLockRecord>;
    if (typeof record?.token === 'string' && typeof record.acquiredAt === 'number') {
      if (typeof record.refreshedAt !== 'number') delete record.refreshedAt;
      return record as SyncLockRecord;
    }
  } catch {
    // Corrupt value: fall through and let the caller overwrite it.
  }
  debugLog(`[syncLock] Ignoring unreadable lock value for ${key}`);
  return null;
}

/**
 * Describe how long ago a lock was taken, for the "already running" message.
 */
function describeAge(ageMs: number): string {
  const minutes = Math.floor(ageMs / 60000);
  if (minutes < 1) return 'less than a minute ago';
  return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
}

/**
 * Describe when an unrefreshed lock expires, for the "already running" message.
 */
function describeExpiry(idleMs: number): string {
  const minutes = Math.ceil((SYNC_LOCK_TTL_MS - idleMs) / 60000);
  return minutes <= 1 ? 'in about a minute' : `in ${minutes} minutes`;
}

/** Whether an account is being synced in this browser, in any tab */
export function isSyncRunning(): boolean {
  return browserStorage
    .listKeys()
    .filter((key) => key.includes('_sync_lock_'))
    .some((key) => {
      const record = readLock(key);
      return record !== null && Date.now() - (record.refreshedAt ?? record.acquiredAt) < SYNC_LOCK_TTL_MS;
    });
}

/**
 * Acquire the sync lock for one account.
 *
 * Call it first thing inside the sync's `try`, and release it in `finally`.
 * The lock is refreshed every SYNC_LOCK_REFRESH_MS until released; a lock not
 * refreshed for SYNC_LOCK_TTL_MS is taken over.
 *
 * @param integrationId - Integration identifier (e.g. 'rogersbank')
 * @param accountId - Source account ID
 * @returns The held lock
 * @throws When another sync of the same account holds the lock
 */
export function acquireSyncLock(integrationId: string, accountId: string): SyncLock {
  const key = getLockKey(integrationId, accountId);
  const now = Date.now();
  const existing = readLock(key);

  if (existing) {
    const idleMs = now - (existing.refreshedAt ?? existing.acquiredAt);
    if (idleMs < SYNC_LOCK_TTL_MS) {
      throw new Error(
        `Another sync of this account is already running (started ${describeAge(now - existing.acquiredAt)}), possibly in another tab. ` +
          `Wait for it to finish, or try again ${describeExpiry(idleMs)} if it has stopped.`,
      );
    }
    debugLog(`[syncLock] Taking over abandoned lock ${key} (not refreshed for ${Math.round(idleMs / 1000)}s)`);
  }

  const token = `${now}-${Math.random().toString(36).slice(2)}`;
  browserStorage.set(key, JSON.stringify({ token, acquiredAt: now, refreshedAt: now } satisfies SyncLockRecord));
  debugLog(`[syncLock] Acquired ${key}`);

  // Keep the lock fresh while this sync runs. If it was taken over meanwhile
  // (this tab stalled past the TTL), leave the new owner's lock alone.
  const refresh = (): void => {
    const current = readLock(key);
    if (current?.token !== token) return;
    browserStorage.set(key, JSON.stringify({ ...current, refreshedAt: Date.now() } satisfies SyncLockRecord));
  };
  const refreshTimer = setInterval(refresh, SYNC_LOCK_REFRESH_MS);

  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    clearInterval(refreshTimer);
    window.removeEventListener('pagehide', release);

    // Only remove our own lock: an abandoned one may have been taken over.
    if (readLock(key)?.token === token) {
      browserStorage.delete(key);
      debugLog(`[syncLock] Released ${key}`);
    }
  };
  window.addEventListener('pagehide', release);

  return { release };
}
