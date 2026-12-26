/**
 * Balance step of the modular sync orchestrator: loads the balance, or its
 * history where the integration has one, and uploads it.
 *
 * @module services/common/balanceStep
 */

import { getTodayLocal } from '../../core/utils';
import accountService from './accountService';
import { applyBalanceSign, executeBalanceUploadStep } from './balanceUpload';
import {
  readStoredBalanceBaseline,
  summaryTypeForMonarchType,
  type BalanceSummaryType,
} from '../../utils/balanceChange';
import type { IntegrationManifest } from '../../integrations/types';

/**
 * Read the balance the previous sync uploaded, converted back to the source's
 * own sign. Both fields are written together after a successful balance upload;
 * an account synced by an older version has no date, so it has no baseline.
 */
function readPreviousBalance(
  accountData: Record<string, unknown> | null | undefined,
  invertBalance: boolean,
): { date: string; amount: number } | null {
  const baseline = readStoredBalanceBaseline(accountData);
  if (!baseline) return null;
  // The stored value is in Monarch's sign; the sign flip is its own inverse.
  return { date: baseline.date, amount: applyBalanceSign(baseline.amount, invertBalance) as number };
}

/**
 * The progress dialog's summary type for an account, from the Monarch account
 * type the manifest creates it as. Mixed-type integrations resolve it per account.
 */
function resolveSummaryAccountType(
  manifest: Pick<IntegrationManifest, 'accountCreateDefaults' | 'accountDefaultsForAccount'>,
  account: Record<string, unknown>,
): BalanceSummaryType {
  const defaults =
    manifest.accountDefaultsForAccount?.(account)?.accountCreateDefaults ?? manifest.accountCreateDefaults;
  return summaryTypeForMonarchType(defaults?.accountType);
}

/**
 * Upload the account's balance: fetch it from the source, rebuild the history
 * from the fetched transactions where the integration can, and upload it.
 * Runs before transactions are uploaded and does not need them: when they could
 * not be fetched (`fetchData` is null), a history built from them is replaced by
 * today's balance.
 *
 * @returns The upload result; throws when the source balance cannot be loaded
 */
export async function executeBalanceStep({
  integrationId,
  manifest,
  hooks,
  api,
  account,
  accountDisplayName,
  monarchAccountId,
  fromDate,
  firstSync,
  reconstructBalance,
  fetchData,
  finalSync = false,
  progressDialog,
  abortController,
}) {
  if (abortController.signal.aborted) throw new Error('Cancelled');
  const { accountId } = account;

  progressDialog.updateStepStatus(accountId, 'balance', 'processing', 'Preparing...');

  const balanceAccountData = accountService.getAccountData(integrationId, accountId);
  const invertBalance = balanceAccountData?.invertBalance === true;

  let currentBalance;
  let balanceHistory = null;
  let sourceHistory: Array<{ date: string; amount: number }> | null = null;
  const fetchesHistory = Boolean(hooks.fetchBalanceHistory) && (!firstSync || reconstructBalance);

  if (fetchesHistory) {
    const history = await hooks.fetchBalanceHistory(api, accountId, fromDate, {
      onProgress: (message: string) => progressDialog.updateStepStatus(accountId, 'balance', 'processing', message),
      signal: abortController.signal,
      finalSync,
    });
    if (abortController.signal.aborted) throw new Error('Cancelled');
    sourceHistory = history;
    currentBalance = history[history.length - 1]?.amount ?? null;
    balanceHistory = history.map(({ date, amount }) => ({ date, amount: applyBalanceSign(amount, invertBalance) }));
  } else {
    const balanceData = await api.getBalance(accountId);
    currentBalance = balanceData.currentBalance;
  }

  // Build balance history if reconstruction is possible.
  // On first sync: only if user opted in (reconstructBalance flag from date picker).
  // On subsequent syncs: always reconstruct when the hook and metadata are available,
  // so Monarch gets multi-day balance coverage instead of just today's snapshot.
  const shouldReconstruct = !!(
    hooks.buildBalanceHistory &&
    fetchData?.metadata &&
    (firstSync ? reconstructBalance : true)
  );

  if (shouldReconstruct) {
    progressDialog.updateStepStatus(accountId, 'balance', 'processing', 'Reconstructing...');
    balanceHistory = hooks.buildBalanceHistory({
      currentBalance,
      metadata: fetchData.metadata,
      fromDate,
      invertBalance,
      firstSync,
      previousBalance: firstSync ? null : readPreviousBalance(balanceAccountData, invertBalance),
    });
  }

  // Today's balance alone leaves the days before it for the next sync, which
  // rebuilds them from the previous baseline. Moving it to today would skip them.
  const leavesGap = Boolean(hooks.buildBalanceHistory) && manifest.capabilities?.hasTransactions === true && !fetchData;

  const result = await executeBalanceUploadStep({
    keepBaseline: leavesGap,
    integrationId,
    sourceAccountId: accountId,
    monarchAccountId,
    accountName: accountDisplayName,
    currentBalance,
    invertBalance,
    reconstructBalance: shouldReconstruct || fetchesHistory,
    balanceHistory,
    fromDate,
    summaryAccountType: resolveSummaryAccountType(manifest, account),
    progressDialog,
  });
  if (result.success) {
    hooks.onBalanceUploaded?.({
      accountId,
      firstSync,
      balances: sourceHistory ?? [{ date: getTodayLocal(), amount: currentBalance }],
    });
  }
  return result;
}
