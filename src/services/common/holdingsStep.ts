/**
 * Holdings step of the modular sync orchestrator.
 *
 * Runs the shared holdings orchestrator (`holdingsSync`) for modular
 * integrations that opt in: `capabilities.hasHoldings` plus the
 * `fetchPositions` and `holdingsHooks` sync hooks. Legacy integrations
 * (Questrade, Wealthsimple) call `holdingsSync` from their own services.
 *
 * The step never fails the sync: an error is reported on the step and the
 * balance upload still runs.
 *
 * @module services/common/holdingsStep
 */

import { debugLog } from '../../core/utils';
import { processAccountPositions } from './holdingsSync';
import type {
  HoldingsSyncResult, IntegrationApi, IntegrationCapabilities, SyncHooks,
} from '../../integrations/types';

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
 * @returns True when the integration declares holdings and supplies both hooks
 */
export function isHoldingsStepEnabled(
  capabilities: Partial<IntegrationCapabilities> | undefined,
  hooks: Partial<SyncHooks> | undefined,
): boolean {
  return Boolean(capabilities?.hasHoldings && hooks?.fetchPositions && hooks?.holdingsHooks);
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

/**
 * Fetch positions and sync them to Monarch holdings.
 *
 * @param params - Step parameters
 * @param params.integrationId - Integration ID
 * @param params.accountId - Source account ID
 * @param params.monarchAccountId - Monarch account ID
 * @param params.api - Integration API client
 * @param params.hooks - Integration sync hooks (with `fetchPositions` and `holdingsHooks`)
 * @param params.progressDialog - Progress dialog
 * @param params.monarchAccount - Stored Monarch account mapping, to skip balance-only accounts
 * @returns The holdings result, or null when the positions could not be fetched
 */
export async function executeHoldingsStep({
  integrationId, accountId, monarchAccountId, api, hooks, progressDialog, monarchAccount,
}: {
  integrationId: string;
  accountId: string;
  monarchAccountId: string;
  api: IntegrationApi;
  hooks: SyncHooks;
  progressDialog: StepProgressDialog;
  monarchAccount?: Record<string, unknown> | null;
}): Promise<HoldingsSyncResult | null> {
  const report = (status: string, message: string) => progressDialog.updateStepStatus(
    accountId, HOLDINGS_STEP_KEY, status, message,
  );
  if (!hooks.fetchPositions || !hooks.holdingsHooks) {
    report('skipped', 'Not available');
    return null;
  }
  if (!tracksHoldings(monarchAccount)) {
    debugLog(`[holdingsStep] Skipping holdings for ${integrationId}/${accountId}: the Monarch account tracks balance only`);
    report('skipped', 'Monarch account tracks balance only');
    return null;
  }

  report('processing', 'Fetching positions...');
  let positions: Record<string, unknown>[];
  try {
    positions = await hooks.fetchPositions(api, accountId);
  } catch (error) {
    debugLog(`[holdingsStep] Could not fetch positions for ${integrationId}/${accountId}:`, error);
    report('error', (error as Error).message);
    return null;
  }

  const result = await processAccountPositions(
    integrationId, accountId, monarchAccountId, positions, hooks.holdingsHooks,
    { updateStatus: report },
  );
  if (result.success && result.positionsSkipped > 0) {
    report('success', `${result.positionsProcessed} synced, ${result.positionsSkipped} skipped`);
  }
  return result;
}
