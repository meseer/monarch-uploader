/**
 * Sync Report
 *
 * Tells Fistful how a sync went, so that its maintainer sees when a bank stops
 * working. On by default, with a switch in the settings, and nothing is sent
 * before the user could read about it. It holds only what is listed in
 * `SyncOutcome`: no names, no amounts, no error messages, and no number of the
 * device (ADR-012).
 */

import { STORAGE } from '../core/config';
import { debugLog } from '../core/utils';
import { sendSyncOutcome } from '../api/fistful';

declare function GM_getValue(key: string, defaultValue?: unknown): unknown;
declare function GM_setValue(key: string, value: unknown): void;

/** Where a sync first failed, or that it was for being signed out or offline */
export type SyncProblem = 'signed_out' | 'network' | 'load_accounts' | 'load_transactions' | 'upload_transactions' | 'balance' | 'other';

export interface SyncOutcome {
  /** The integration's id, such as `questrade` */
  institution: string;
  result: 'complete' | 'partial' | 'failed' | 'cancelled';
  problem?: SyncProblem;
  seconds: number;
  /** Accounts that worked */
  accounts: number;
  /** Transactions sent to Monarch */
  transactions: number;
}

export function isSyncSharingOn(): boolean {
  return GM_getValue(STORAGE.SYNC_SHARING_OFF, false) !== true;
}

export function setSyncSharing(isOn: boolean): void {
  GM_setValue(STORAGE.SYNC_SHARING_OFF, !isOn);
}

/** Whether the user has seen the note about it */
export function isSyncSharingKnown(): boolean {
  return GM_getValue(STORAGE.SYNC_SHARING_KNOWN, false) === true;
}

export function markSyncSharingKnown(): void {
  GM_setValue(STORAGE.SYNC_SHARING_KNOWN, true);
}

const SIGNED_OUT = /not (signed|logged) in|not authenticated|authentication required|session (has )?expired|session not found|token (expired|not found)|signed in to a different account|sure you are (signed|logged) in|(status|http|code|error)[ :]*40[13]\b/i;
const NETWORK = /HTTP request (failed|timed out)|network error|failed to fetch|^load failed/i;

/** A word for a failure. The message itself can hold an account's name, so it never leaves the browser. */
export function describeProblem(error: unknown, step: SyncProblem): SyncProblem {
  const message = error instanceof Error ? error.message : String(error);
  if (SIGNED_OUT.test(message)) return 'signed_out';
  if (NETWORK.test(message)) return 'network';
  return step;
}

/** Never throws, and nothing waits for it. An outcome that does not get through is lost, which a trend can take. */
export async function shareSyncOutcome(outcome: SyncOutcome): Promise<void> {
  try {
    if (!isSyncSharingOn() || !isSyncSharingKnown()) return;
    await sendSyncOutcome(outcome);
  } catch (error) {
    debugLog('Could not share how the sync went:', error);
  }
}
