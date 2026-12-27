/**
 * Sync Sharing
 * The switch in the settings for sharing how syncs went
 */

import { isSyncSharingOn, setSyncSharing } from '../../services/syncReport';
import { createSwitchLine } from './setupHome';

export function createSyncSharingSetting(): HTMLElement {
  const line = createSwitchLine(
    {
      id: 'sync-sharing-toggle',
      textId: 'sync-sharing-text',
      title: 'Share diagnostics',
      detail: 'Helps fix sync issues. No names or amounts.',
      isOn: isSyncSharingOn(),
    },
    setSyncSharing,
  );
  line.id = 'sync-sharing-setting';
  line.style.marginTop = '16px';
  return line;
}
