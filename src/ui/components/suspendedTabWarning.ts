/**
 * Suspended Tab Warning
 *
 * Asked before a sync starts when the page stayed open while the computer
 * slept or the browser froze the tab. The userscript manager may then drop what
 * the uploader saves (see `core/tabSuspension`), so the next sync would upload
 * the same transactions again. The user can reload the page, which makes saving
 * reliable again, or sync anyway.
 */

import { getTabSuspension, acknowledgeTabSuspension, type TabSuspension } from '../../core/tabSuspension';
import { debugLog } from '../../core/utils';
import { showConfirmationDialog } from './confirmationDialog';

/** Thrown by a sync that stops because the user chose to reload the page. */
export const RELOADING_BEFORE_SYNC_MESSAGE = 'Reloading the page before syncing';

function buildMessage(suspension: TabSuspension): string {
  const cause = suspension.reason === 'sleep'
    ? 'This page stayed open while your computer was asleep.'
    : 'Your browser paused this page while it was in the background.';
  return `${cause} After that, your userscript manager may not save what the uploader records, `
    + 'so the next sync could upload the same transactions again. Reload the page before syncing.';
}

/**
 * Warn before syncing from a page that was suspended while open.
 *
 * Returns true when the sync should go ahead: the page was never suspended, or
 * the user chose to sync anyway (then it is not asked again until the next
 * suspension). Returns false after starting a page reload.
 *
 * @param reload - Reloads the page; replaceable for tests
 */
export async function confirmSyncAfterTabSuspension(
  reload: () => void = () => window.location.reload(),
): Promise<boolean> {
  const suspension = getTabSuspension();
  if (!suspension) return true;

  const reloadChosen = await showConfirmationDialog(buildMessage(suspension), 'Reload page', 'Sync anyway');
  if (reloadChosen) {
    debugLog('[suspendedTabWarning] Reloading the page before syncing');
    reload();
    return false;
  }

  debugLog('[suspendedTabWarning] User chose to sync anyway after a suspension:', suspension);
  acknowledgeTabSuspension();
  return true;
}

/**
 * Run the suspended-tab check at the start of a sync, stopping the sync when the
 * page is being reloaded.
 *
 * @throws Error with RELOADING_BEFORE_SYNC_MESSAGE when the user chose to reload
 */
export async function ensureSafeToSync(): Promise<void> {
  if (!(await confirmSyncAfterTabSuspension())) {
    throw new Error(RELOADING_BEFORE_SYNC_MESSAGE);
  }
}
