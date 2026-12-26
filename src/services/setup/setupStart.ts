/**
 * Setup Start
 * What happens to the stored setup when a page opens
 */

import { migrateAllLegacyStorage } from '../common/legacyMigration';
import { STORAGE } from '../../core/config';
import { browserStorage, getSetupOnlyOnFistful } from '../../core/storageAdapter';
import { noticeLostSetup } from './setupCopy';
import { getSetupKeys } from './setupParts';
import { watchSetup } from './setupSession';

/**
 * Must run after the integrations are registered, and before anything else
 * changes the setup. The order matters: a migration can write into a value that
 * the storage has lost, and then nobody could tell any more that it was lost.
 */
export function startSetup(): void {
  // Nothing to look for or to convert: it comes from Fistful as it is
  // Something is left only if the page was closed while it was removed
  if (getSetupOnlyOnFistful()) {
    [...getSetupKeys(), STORAGE.FISTFUL_SETUP_COPY].forEach((key) => browserStorage.delete(key));
  } else {
    noticeLostSetup();
    migrateAllLegacyStorage();
  }
  watchSetup();
}
