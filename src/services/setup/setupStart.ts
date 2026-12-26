/**
 * Setup Start
 * What happens to the stored setup when a page opens
 */

import { migrateAllLegacyStorage } from '../common/legacyMigration';
import { noticeLostSetup } from './setupCopy';
import { watchSetup } from './setupSession';

/**
 * Must run after the integrations are registered, and before anything else
 * changes the setup. The order matters: a migration can write into a value that
 * the storage has lost, and then nobody could tell any more that it was lost.
 */
export function startSetup(): void {
  noticeLostSetup();
  migrateAllLegacyStorage();
  watchSetup();
}
