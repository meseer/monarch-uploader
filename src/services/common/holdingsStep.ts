/**
 * Holdings step of the modular sync orchestrator.
 *
 * Runs the shared holdings orchestrator (`holdingsSync`) for modular
 * integrations that opt in: `capabilities.hasHoldings` plus the
 * `holdingsHooks` sync hooks. An integration can also
 * call `holdingsSync` itself.
 *
 * The step never fails the sync: an error is reported on the step and the
 * balance upload still runs.
 *
 * @module services/common/holdingsStep
 */

import { debugLog } from '../../core/utils';
import monarchApi from '../../api/monarch';
import accountService from './accountService';
import { processAccountPositions } from './holdingsSync';
import type { AccountReads } from './accountReads';
import type { HoldingsSyncResult, IntegrationCapabilities, SyncHooks } from '../../integrations/types';

interface StepProgressDialog {
  updateStepStatus: (accountId: string, step: string, status: string, message: string) => void;
}

/** Progress-dialog step key for the holdings step. */
export const HOLDINGS_STEP_KEY = 'holdings';

/**
 * Whether the holdings step applies to an integration.
 *
 * @param capabilities - Manifest capabilities
 * @param hooks - Integration sync hooks
 * @returns True when the integration declares holdings and supplies the hooks
 */
export function isHoldingsStepEnabled(
  capabilities: Partial<IntegrationCapabilities> | undefined,
  hooks: Partial<SyncHooks> | undefined,
): boolean {
  return Boolean(capabilities?.hasHoldings && hooks?.holdingsHooks);
}

/**
 * Whether a Monarch account can hold holdings. A manual investment account
 * created as "balance only" cannot (Monarch refuses to add holdings to it);
 * accounts without the manual flag are left to try, as Wealthsimple does.
 *
 * @param monarchAccount - Stored Monarch account mapping
 * @returns False only for a manual account that does not track holdings
 */
export function tracksHoldings(monarchAccount: Record<string, unknown> | null | undefined): boolean {
  if (monarchAccount?.isManual !== true) return true;
  return monarchAccount.manualInvestmentsTrackingMethod === 'holdings';
}

/** Whether the stored mapping already carries enough Monarch metadata to know if it tracks holdings. */
function hasTrackingInfo(monarchAccount: Record<string, unknown> | null | undefined): boolean {
  if (typeof monarchAccount?.isManual !== 'boolean') return false;
  if (monarchAccount.isManual === false) return true;
  return monarchAccount.manualInvestmentsTrackingMethod !== undefined;
}

/**
 * Refresh Monarch account tracking metadata when the stored mapping lacks it
 * (e.g., mappings saved before `isManual` / `manualInvestmentsTrackingMethod`
 * were persisted, or accounts chosen from the selector without those fields).
 */
async function resolveMonarchAccountForHoldings(
  integrationId: string,
  accountId: string,
  monarchAccountId: string,
  monarchAccount: Record<string, unknown> | null | undefined,
): Promise<Record<string, unknown> | null | undefined> {
  if (hasTrackingInfo(monarchAccount)) return monarchAccount;
  try {
    const accounts = await monarchApi.getFilteredAccounts({});
    const fresh = accounts.find((acc) => acc.id === monarchAccountId);
    if (!fresh) return monarchAccount;
    const enriched = {
      ...(monarchAccount || {}),
      id: monarchAccountId,
      displayName: monarchAccount?.displayName ?? fresh.displayName,
      isManual: fresh.isManual,
      manualInvestmentsTrackingMethod: fresh.manualInvestmentsTrackingMethod,
    };
    accountService.updateAccountInList(integrationId, accountId, { monarchAccount: enriched });
    return enriched;
  } catch (error) {
    debugLog(`[holdingsStep] Could not refresh Monarch account ${monarchAccountId}:`, (error as Error).message);
    return monarchAccount;
  }
}

/**
 * Fetch positions and sync them to Monarch holdings.
 *
 * @param params - Step parameters
 * @param params.integrationId - Integration ID
 * @param params.accountId - Source account ID
 * @param params.monarchAccountId - Monarch account ID
 * @param params.reads - Gives the positions
 * @param params.hooks - Integration sync hooks (with `holdingsHooks`)
 * @param params.progressDialog - Progress dialog
 * @param params.monarchAccount - Stored Monarch account mapping, to skip balance-only accounts
 * @returns The holdings result, or null when the positions could not be fetched
 */
export async function executeHoldingsStep({
  integrationId,
  accountId,
  monarchAccountId,
  reads,
  hooks,
  progressDialog,
  monarchAccount,
}: {
  integrationId: string;
  accountId: string;
  monarchAccountId: string;
  reads: Pick<AccountReads, 'positions'>;
  hooks: SyncHooks;
  progressDialog: StepProgressDialog;
  monarchAccount?: Record<string, unknown> | null;
}): Promise<HoldingsSyncResult | null> {
  const report = (status: string, message: string) =>
    progressDialog.updateStepStatus(accountId, HOLDINGS_STEP_KEY, status, message);
  if (!hooks.holdingsHooks) {
    report('skipped', 'Not available');
    return null;
  }
  const resolvedAccount = await resolveMonarchAccountForHoldings(
    integrationId,
    accountId,
    monarchAccountId,
    monarchAccount,
  );
  if (!tracksHoldings(resolvedAccount)) {
    debugLog(
      `[holdingsStep] Skipping holdings for ${integrationId}/${accountId}: the Monarch account tracks balance only`,
    );
    report('skipped', 'Monarch account tracks balance only');
    return null;
  }

  report('processing', 'Fetching positions...');
  let fetched: Awaited<ReturnType<AccountReads['positions']>>;
  try {
    fetched = await reads.positions();
  } catch (error) {
    debugLog(`[holdingsStep] Could not fetch positions for ${integrationId}/${accountId}:`, error);
    report('error', (error as Error).message);
    return null;
  }

  if (!fetched) {
    report('skipped', 'Not available');
    return null;
  }

  const isComplete = Array.isArray(fetched);
  const { positions, error } = Array.isArray(fetched) ? { positions: fetched, error: undefined } : fetched;
  const result = await processAccountPositions(
    integrationId,
    accountId,
    monarchAccountId,
    positions,
    hooks.holdingsHooks,
    { updateStatus: report },
    { removeMissing: isComplete },
  );
  if (error) {
    report('error', result.positionsProcessed > 0 ? `${result.positionsProcessed} synced\n${error}` : error);
    return { ...result, success: false, error };
  }
  if (result.success && result.positionsSkipped > 0) {
    report('success', `${result.positionsProcessed} synced, ${result.positionsSkipped} skipped`);
  }
  return result;
}
