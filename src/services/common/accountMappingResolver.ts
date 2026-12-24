/**
 * Account Mapping Resolver
 *
 * Generic service that resolves the Monarch account mapping for any
 * integration. Handles the full flow: check existing mapping, check
 * skip state, show account selector, save mapping, and set logo.
 *
 * This replaces the per-integration account mapping logic that was
 * previously duplicated in each upload service.
 *
 * @module services/common/accountMappingResolver
 */

import { debugLog } from '../../core/utils';
import monarchApi from '../../api/monarch';
import { hasCapability, ACCOUNT_SETTINGS } from '../../core/integrationCapabilities';
import accountService from './accountService';
import toast from '../../ui/toast';
import { showMonarchAccountSelectorWithCreate } from '../../ui/components/accountSelectorWithCreate';
import { showBusyOverlay } from '../../ui/components/busyOverlay';
import type { IntegrationAccountDefaults } from '../../integrations/types';

/**
 * Pull the cardholder sync choices out of the dialog's result.
 *
 * The creation dialog reports these rather than saving them — it knows the
 * Monarch account it created but not the *source* account these settings live
 * on. Folding them into the mapping write keeps persistence in the service layer
 * and avoids a second write.
 *
 * Returns an empty object when the dialog did not offer the controls (integration
 * without the capability, or an existing account was selected), so the mapping
 * payload is unchanged for everyone else.
 */
function extractCardholderSettings(
  monarchAccount: Record<string, unknown>,
): Record<string, string> {
  const settings: Record<string, string> = {};

  const ownerMode = monarchAccount[ACCOUNT_SETTINGS.CARDHOLDER_OWNER_MODE];
  const tagMode = monarchAccount[ACCOUNT_SETTINGS.CARDHOLDER_TAG_MODE];

  if (typeof ownerMode === 'string') {
    settings[ACCOUNT_SETTINGS.CARDHOLDER_OWNER_MODE] = ownerMode;
  }
  if (typeof tagMode === 'string') {
    settings[ACCOUNT_SETTINGS.CARDHOLDER_TAG_MODE] = tagMode;
  }

  return settings;
}

/** Parameters for resolveAccountMapping */
interface ResolveAccountMappingParams {
  integrationId: string;
  manifest: {
    accountKeyName: string;
    accountCreateDefaults?: Record<string, unknown>;
    accountDefaultsForAccount?: (account: Record<string, unknown>) => IntegrationAccountDefaults;
    logoCloudinaryId?: string | null;
  };
  account: { accountId: string; [key: string]: unknown };
  accountDisplayName: string;
  buildAccountEntry: (account: unknown) => Record<string, unknown>;
}

/** Result of resolveAccountMapping */
interface ResolveAccountMappingResult {
  monarchAccount?: Record<string, unknown>;
  skipped?: boolean;
  cancelled?: boolean;
}

/**
 * Resolve the Monarch account mapping for a source account.
 *
 * Flow:
 * 1. Check if sync is turned off for the account (skipped before, or disabled
 *    in settings) → return skipped, mapped or not
 * 2. Check existing mapping and apply account-type balance defaults
 * 3. Show account selector dialog with manifest-driven defaults
 * 4. Handle cancel/skip/selection
 * 5. Save mapping to consolidated storage
 * 6. Set logo on newly created Monarch accounts
 *
 * @param {Object} params - Parameters
 * @param {string} params.integrationId - Integration identifier (e.g., 'mbna')
 * @param {import('../../integrations/types').IntegrationManifest} params.manifest - Integration manifest
 * @param {Object} params.account - Raw source account with accountId
 * @param {string} params.accountDisplayName - Display name for the account
 * @param {Function} params.buildAccountEntry - Hook: (account) => source account storage shape
 * @returns {Promise<{monarchAccount?: Object, skipped?: boolean, cancelled?: boolean}>}
 */
export async function resolveAccountMapping({
  integrationId, manifest, account, accountDisplayName, buildAccountEntry,
}: ResolveAccountMappingParams): Promise<ResolveAccountMappingResult> {
  const accountId = account.accountId;

  // 1. Sync turned off: skipped in the selector, or disabled in settings
  const storedAccount = accountService.getAccountData(integrationId, accountId);
  if (storedAccount?.syncEnabled === false) {
    debugLog(`[${integrationId}] Sync is off for:`, accountDisplayName);
    return { skipped: true };
  }

  // 2. Check existing mapping
  const existing = accountService.getMonarchAccountMapping(integrationId, accountId);
  if (existing) {
    // Fill in the account's balance direction only when none is stored (an
    // account mapped outside the selector). A stored value may be the user's
    // own choice from the settings toggle, so it is never overwritten.
    const accountDefaults = manifest.accountDefaultsForAccount?.(account);
    const defaultInvertBalance = accountDefaults?.settings?.invertBalance;
    if (typeof defaultInvertBalance === 'boolean' && storedAccount
      && typeof storedAccount.invertBalance !== 'boolean') {
      const updated = accountService.updateAccountInList(integrationId, accountId, { invertBalance: defaultInvertBalance });
      if (!updated) throw new Error(`Failed to update balance direction for ${integrationId} account ${accountId}`);
    }

    debugLog(`[${integrationId}] Using existing mapping:`, accountDisplayName, '→', existing.displayName);
    return { monarchAccount: existing };
  }

  // 3. Show account selector with manifest-driven defaults
  debugLog(`[${integrationId}] No mapping for`, accountDisplayName, '— showing account selector');

  const accountDefaults = manifest.accountDefaultsForAccount?.(account);
  const creationDefaults = accountDefaults?.accountCreateDefaults ?? manifest.accountCreateDefaults;
  const settingsDefaults = accountDefaults?.settings ?? {};
  const createDefaults = {
    defaultName: accountDisplayName,
    ...(creationDefaults || {}),
    // A capability flag, not an integration id: the dialog stays generic
    // Monarch-account UI and only needs to know whether to offer the controls.
    supportsCardholders: hasCapability(integrationId, 'hasCardholders'),
  } as Record<string, unknown>;

  const monarchAccountRaw = await new Promise((resolve) => {
    showMonarchAccountSelectorWithCreate(
      [],
      (selectedAccount) => resolve(selectedAccount),
      null,
      (creationDefaults?.accountType as string) || 'credit',
      createDefaults as Parameters<typeof showMonarchAccountSelectorWithCreate>[4],
    );
  });

  // 4. Handle cancel
  if (!monarchAccountRaw) {
    toast.show('Account mapping cancelled', 'info', 2000);
    return { cancelled: true };
  }

  const monarchAccount = monarchAccountRaw as Record<string, unknown>;

  if (monarchAccount.cancelled) {
    return { cancelled: true };
  }

  // 5. Handle skip
  if (monarchAccount.skipped) {
    const skippedData = {
      [manifest.accountKeyName]: buildAccountEntry(account),
      monarchAccount: null,
      syncEnabled: false,
      lastSyncDate: null,
      ...settingsDefaults,
    };
    accountService.upsertAccount(integrationId, skippedData);
    toast.show(`${accountDisplayName}: skipped`, 'info', 2000);
    return { skipped: true };
  }

  // 6-7. Save the mapping and set the logo. The logo call is a network request,
  // so keep a busy overlay up rather than showing an empty screen.
  const busy = showBusyOverlay(`Saving "${monarchAccount.displayName}"...`);
  try {
    // Include any cardholder sync choices made in the dialog
    const cardholderSettings = extractCardholderSettings(monarchAccount);

    const mappingData = {
      [manifest.accountKeyName]: buildAccountEntry(account),
      monarchAccount: {
        id: monarchAccount.id,
        displayName: monarchAccount.displayName,
        ...(typeof monarchAccount.isManual === 'boolean' ? { isManual: monarchAccount.isManual } : {}),
        ...(monarchAccount.manualInvestmentsTrackingMethod !== undefined
          ? { manualInvestmentsTrackingMethod: monarchAccount.manualInvestmentsTrackingMethod }
          : {}),
      },
      syncEnabled: true,
      lastSyncDate: null,
      ...settingsDefaults,
      ...cardholderSettings,
    };
    accountService.upsertAccount(integrationId, mappingData);

    if (Object.keys(cardholderSettings).length > 0) {
      debugLog(`[${integrationId}] Cardholder sync settings from creation dialog:`, cardholderSettings);
    }

    debugLog(`[${integrationId}] Account mapping saved:`, accountDisplayName, '→', monarchAccount.displayName);
    toast.show(`Mapped: ${accountDisplayName} → ${monarchAccount.displayName}`, 'success', 3000);

    // 7. Set logo on newly created accounts
    if (monarchAccount.newlyCreated && manifest.logoCloudinaryId) {
      try {
        await monarchApi.setAccountLogo(monarchAccount.id as string, manifest.logoCloudinaryId);
        debugLog(`[${integrationId}] Account logo set for newly created account`);
      } catch (error) {
        debugLog(`[${integrationId}] Failed to set account logo:`, (error as Error).message);
      }
    }

    return { monarchAccount };
  } finally {
    busy.close();
  }
}

export default {
  resolveAccountMapping,
};
