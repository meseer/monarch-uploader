/**
 * Multi-account sync
 *
 * Syncs several accounts of one modular integration the way the legacy
 * integrations do: first every account is mapped to a Monarch account (creating
 * it when needed) and given its start date, then all of them are synced under
 * one progress dialog with a single summary.
 *
 * @module services/common/multiAccountSync
 */

import { debugLog } from '../../core/utils';
import { showProgressDialog } from '../../ui/components/progressDialog';
import { markAccountClosed } from './accountClosure';
import { prepareAccountForSync, syncAccount, type PreparedAccount } from './syncOrchestrator';

export interface AccountToSync {
  /** Source account; entries without an `accountId` are ignored. */
  account: { accountId?: string; [key: string]: unknown };
  accountDisplayName: string;
}

export interface MultiAccountSyncResult {
  /** Accounts synced successfully */
  success: number;
  /** Accounts that failed to sync */
  failed: number;
  /** Accounts the user chose to skip */
  skipped: number;
  /** True when the user cancelled while mapping or syncing */
  cancelled: boolean;
}

interface MultiAccountSyncParams {
  integrationId: string;
  /** The integration manifest; only `displayName` is read here, the rest is passed through. */
  manifest: { displayName: string };
  hooks: unknown;
  api: unknown;
  accounts: AccountToSync[];
  /** Sync every account again from this day (`YYYY-MM-DD`) instead of from its last sync */
  startDate?: string;
}

/**
 * Map every account first, then sync them all in one progress dialog.
 *
 * Cancelling while mapping stops everything before any upload starts.
 * Cancelling during the sync stops after the current account. A failure in one
 * account never stops the others.
 */
export async function syncAccountsTogether({
  integrationId, manifest, hooks, api, accounts, startDate,
}: MultiAccountSyncParams): Promise<MultiAccountSyncResult> {
  const result: MultiAccountSyncResult = {
    success: 0, failed: 0, skipped: 0, cancelled: false,
  };

  // Phase 1: mappings and start dates, one dialog at a time
  const prepared: PreparedAccount[] = [];
  for (const { account, accountDisplayName } of accounts) {
    if (!account.accountId) {
      debugLog(`[${integrationId}] Skipping account with no accountId:`, account);
      continue;
    }

    const outcome = await prepareAccountForSync({
      integrationId, manifest, hooks, api, account, accountDisplayName, startDate,
    } as Parameters<typeof prepareAccountForSync>[0]);

    if ('cancelled' in outcome) {
      debugLog(`[${integrationId}] Preparation cancelled at "${accountDisplayName}": ${outcome.message}`);
      result.cancelled = true;
      return result;
    }
    if ('skipped' in outcome) {
      result.skipped += 1;
      continue;
    }
    prepared.push(outcome.prepared);
  }

  if (prepared.length === 0) return result;

  // Phase 2: one progress dialog for all accounts
  const progressDialog = showProgressDialog(
    prepared.map((item) => ({
      key: item.account.accountId,
      nickname: item.accountDisplayName,
      name: `${manifest.displayName} Upload`,
    })),
    prepared.length === 1
      ? `Syncing ${manifest.displayName} Data to Monarch Money`
      : `Syncing ${manifest.displayName} Accounts to Monarch Money`,
  );

  for (const item of prepared) {
    if (progressDialog.isCancelled()) {
      result.cancelled = true;
      break;
    }

    const outcome = await syncAccount({
      integrationId,
      manifest,
      hooks,
      api,
      account: item.account,
      accountDisplayName: item.accountDisplayName,
      monarchAccount: item.monarchAccount,
      fromDate: item.fromDate,
      reconstructBalance: item.reconstructBalance,
      firstSync: item.firstSync,
      progressDialog,
      finalize: false,
    } as Parameters<typeof syncAccount>[0]);
    debugLog(`[${integrationId}] Sync result for ${item.accountDisplayName}:`, outcome);

    if (outcome.success) {
      result.success += 1;
      if (item.account.pendingClose === true) markAccountClosed(integrationId, item.account.accountId);
    } else if (progressDialog.isCancelled()) {
      result.cancelled = true;
      break;
    } else {
      result.failed += 1;
    }
  }

  progressDialog.hideCancel();
  progressDialog.showSummary({
    success: result.success,
    failed: result.failed,
    skipped: result.skipped,
  });

  return result;
}

export default { syncAccountsTogether };
