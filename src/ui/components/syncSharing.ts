/**
 * Sync Sharing
 * What the user reads about sharing how syncs went: once during a sync, and in the settings
 */

import { debugLog } from '../../core/utils';
import { isSyncSharingKnown, isSyncSharingOn, markSyncSharingKnown, setSyncSharing } from '../../services/syncReport';
import { createToggleSwitch } from './settingsModalHelpers';

const WHAT =
  'the bank, the time it took, how many accounts and transactions, and where it failed. Never names or amounts.';

/**
 * The first time, say in the progress dialog that syncs are shared from the next one on.
 * @param place - Puts it where the user sees it
 */
export function showSyncSharingNote(place: (note: HTMLElement) => void): void {
  try {
    if (isSyncSharingKnown() || !isSyncSharingOn()) return;
    place(createNote());
    markSyncSharingKnown();
  } catch (error) {
    // No error in here reaches the sync
    debugLog('Could not show the note about sharing:', error);
  }
}

function createNote(): HTMLElement {
  const note = document.createElement('div');
  note.id = 'sync-sharing-note';
  note.setAttribute('role', 'status');
  note.style.cssText =
    'flex-shrink: 0; margin: 0 0 12px 0; padding: 10px 12px; border: 1px solid var(--mu-border, #e0e0e0); border-radius: 6px; font-size: 13px; line-height: 1.4; color: var(--mu-text-secondary, #666);';
  const turnOff = document.createElement('button');
  turnOff.id = 'sync-sharing-note-off';
  turnOff.type = 'button';
  turnOff.textContent = 'Turn off';
  turnOff.style.cssText =
    'padding: 0; border: none; background: none; color: inherit; font: inherit; text-decoration: underline; cursor: pointer;';
  turnOff.addEventListener('click', () => {
    setSyncSharing(false);
    note.textContent = 'Turned off. You can change this in the settings.';
  });
  note.append(
    `New: from your next sync on, the uploader tells its maker how each sync went: ${WHAT} `,
    turnOff,
    ' It also counts this device once a day now, signed in or not.',
  );
  return note;
}

/** The switch in the settings */
export function createSyncSharingSetting(): HTMLElement {
  const row = document.createElement('div');
  row.id = 'sync-sharing-setting';
  row.style.cssText =
    'display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-top: 16px;';
  const text = document.createElement('div');
  const title = document.createElement('div');
  title.style.cssText = 'font-weight: 500;';
  title.textContent = 'Share how syncs go';
  const description = document.createElement('div');
  description.style.cssText = 'font-size: 13px; color: var(--mu-text-secondary, #666); line-height: 1.4;';
  description.textContent = `Helps to fix what breaks. Shared are ${WHAT}`;
  text.append(title, description);
  const toggle = createToggleSwitch(
    isSyncSharingOn(),
    (isOn: boolean) => {
      setSyncSharing(isOn);
      markSyncSharingKnown();
    },
    false,
  );
  toggle.style.flexShrink = '0';
  const input = toggle.querySelector('input');
  if (input) {
    input.id = 'sync-sharing-toggle';
    input.setAttribute('aria-label', 'Share how syncs go');
  }
  row.append(text, toggle);
  return row;
}
