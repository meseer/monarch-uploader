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
import { withReadCache } from '../../core/readCache';
import { showProgressDialog } from '../../ui/components/progressDialog';
import { offerFistfulBeforeFirstSync, showFistfulDuringSync } from '../../ui/components/fistfulOffer';
import { offerMigrationBeforeSync } from '../../ui/components/migrationDialog';
import { offerSetupCopyBeforeSync, openSetupBeforeSync, saveSetupAfterSync } from '../../ui/components/setupCopy';
import { ACCOUNT_STATUS } from '../../core/config';
import type { AccountSource } from '../../integrations/accountSource';
import type { SyncHooks } from '../../integrations/types';
import { fistfulSink } from '../../sinks/fistful/accountSink';
import { isSentToFistful, sendAccountWithProgress } from '../fistfulUploads/sendStep';
import { isFollowed } from '../fistfulUploads/uploadKeys';
import { sendChangedAccounts } from '../migration/followMonarch';
import { openMonarchAccount } from '../migration/monarchSource';
import { shareSyncOutcome, type SyncProblem } from '../syncReport';
import {
  CLOSE_STEP,
  closeAccountWithProgress,
  reportClosures,
  type CloseOutcome,
  type ClosingAccount,
  type ClosurePlan,
} from './accountClosure';
import { holdAccount } from './accountHolder';
import { createMonarchAccountsLoader } from './accountMappingResolver';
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
  /** Closed accounts, not counted as synced */
  closed: number;
  /** True when the user cancelled while mapping or syncing */
  cancelled: boolean;
}

interface MultiAccountSyncParams {
  integrationId: string;
  /** The integration manifest; what is not listed here is passed through. */
  manifest: {
    displayName: string;
    accountTypeLabel?: (account: Record<string, unknown>) => string;
    uiExtensions?: { showSkippedAccounts?: boolean };
  };
  hooks: unknown;
  /** Where the accounts come from. Institutions without one still load through `hooks`. */
  source?: AccountSource | null;
  api: unknown;
  accounts: AccountToSync[];
  /** Sync every account again from this day (`YYYY-MM-DD`) instead of from its last sync */
  startDate?: string;
  /** Accounts to close, and unlisted ones to leave alone */
  closures?: ClosurePlan;
}

/** One row of the progress dialog: an account to sync, to close, or both (a final sync) */
interface Task {
  accountId: string;
  accountDisplayName: string;
  /** What kind of account it is, when the integration says */
  typeLabel?: string;
  prepared?: PreparedAccount;
  closing?: ClosingAccount;
}

/**
 * Phase 1: mappings and start dates, one dialog at a time. Counts skipped
 * accounts in `result`, and returns nothing to do when the user cancels.
 */
async function prepareTasks(
  {
    integrationId,
    manifest,
    hooks,
    source,
    api,
    accounts,
    startDate,
    closures,
  }: MultiAccountSyncParams & { closures: ClosurePlan },
  result: MultiAccountSyncResult,
): Promise<{ tasks: Task[]; skippedRows: Task[] }> {
  const tasks: Task[] = [];
  const skippedRows: Task[] = [];
  const loadMonarchAccounts = createMonarchAccountsLoader();
  const typeLabel = (account: Record<string, unknown>) => manifest.accountTypeLabel?.(account);
  const finalSyncs = closures.closing
    .filter(({ closure }) => closure.finalSync)
    .map((closing) => ({ account: closing, accountDisplayName: closing.displayName, closing }));
  const toPrepare: Array<AccountToSync & { closing?: ClosingAccount }> = [...accounts, ...finalSyncs];
  for (const { account, accountDisplayName, closing } of toPrepare) {
    if (!account.accountId) {
      debugLog(`[${integrationId}] Skipping account with no accountId:`, account);
      continue;
    }

    const outcome = await prepareAccountForSync({
      integrationId,
      manifest,
      hooks,
      source,
      api,
      account,
      accountDisplayName,
      startDate,
      loadMonarchAccounts,
    } as Parameters<typeof prepareAccountForSync>[0]);

    if ('cancelled' in outcome) {
      debugLog(`[${integrationId}] Preparation cancelled at "${accountDisplayName}": ${outcome.message}`);
      result.cancelled = true;
      return { tasks: [], skippedRows };
    }
    if ('skipped' in outcome) {
      result.skipped += 1;
      skippedRows.push({ accountId: account.accountId, accountDisplayName, typeLabel: typeLabel(account) });
      continue;
    }
    tasks.push({
      accountId: account.accountId,
      accountDisplayName,
      typeLabel: typeLabel(account),
      prepared: outcome.prepared,
      closing,
    });
  }

  tasks.push(
    ...closures.closing
      .filter(({ closure }) => !closure.finalSync)
      .map((closing) => ({ accountId: closing.accountId, accountDisplayName: closing.displayName, closing })),
  );
  return { tasks, skippedRows };
}

/** What is told about a sync besides its counts */
interface SyncDetails {
  transactions: number;
  problem?: SyncProblem;
}

function describeResult({
  success,
  closed,
  failed,
  cancelled,
}: MultiAccountSyncResult): 'complete' | 'partial' | 'failed' | 'cancelled' {
  if (cancelled) return 'cancelled';
  if (failed === 0) return 'complete';
  return success + closed > 0 ? 'partial' : 'failed';
}

/** Phase 2: sync and close under one progress dialog for all accounts, counting in `result` */
async function runTasks(
  {
    integrationId,
    manifest,
    hooks,
    source,
    api,
    closures,
    askedAboutFistful,
  }: MultiAccountSyncParams & { closures: ClosurePlan; askedAboutFistful: boolean },
  { tasks, skippedRows }: { tasks: Task[]; skippedRows: Task[] },
  result: MultiAccountSyncResult,
): Promise<SyncDetails> {
  const details: SyncDetails = { transactions: 0 };
  const shownSkipped = manifest.uiExtensions?.showSkippedAccounts ? skippedRows : [];
  const rows: Task[] = [
    ...tasks,
    ...shownSkipped,
    ...closures.keptOpen.map((account) => ({ accountId: account.accountId, accountDisplayName: account.displayName })),
  ];
  const progressDialog = showProgressDialog(
    rows.map((row) => ({
      key: row.accountId,
      nickname: row.accountDisplayName,
      name: `${manifest.displayName} Upload`,
      ...(row.typeLabel ? { typeLabel: row.typeLabel } : {}),
      ...(row.closing ? { status: ACCOUNT_STATUS.CLOSED } : {}),
    })),
    `Syncing ${manifest.displayName}`,
  );
  // Not awaited: the sync goes on whatever the user does there
  showFistfulDuringSync(progressDialog.addCorner, askedAboutFistful).catch((error) =>
    debugLog('Could not offer Fistful during the sync:', error),
  );
  shownSkipped.forEach(({ accountId }) => progressDialog.updateProgress(accountId, 'skipped', 'Sync turned off'));
  closures.keptOpen.forEach(({ accountId }) =>
    progressDialog.updateProgress(accountId, 'skipped', 'Not listed, left as is'),
  );

  const { bankFacts } = hooks as SyncHooks;
  const sendsToFistful = isSentToFistful(source ?? bankFacts);
  const closeOutcomes: CloseOutcome[] = [];
  for (const { accountId, accountDisplayName, prepared, closing } of tasks) {
    if (progressDialog.isCancelled()) {
      result.cancelled = true;
      break;
    }

    if (prepared) {
      const monarchId = prepared.monarchAccount?.id as string | undefined;
      const holder =
        source &&
        holdAccount(
          source.open(api as never, { accountId, displayName: accountDisplayName, known: prepared.account }),
          sendsToFistful ? [fistfulSink] : [],
          monarchId,
          monarchId !== undefined && isFollowed(monarchId) ? () => openMonarchAccount(monarchId) : undefined,
        );
      const outcome = await syncAccount({
        integrationId,
        manifest,
        hooks,
        api,
        account: prepared.account,
        accountDisplayName,
        monarchAccount: prepared.monarchAccount,
        fromDate: prepared.fromDate,
        reconstructBalance: prepared.reconstructBalance,
        firstSync: prepared.firstSync,
        finalSync: closing !== undefined,
        sendsToFistful,
        load: holder ? holder.loadFor : null,
        progressDialog,
        finalize: false,
      } as Parameters<typeof syncAccount>[0]);
      debugLog(`[${integrationId}] Sync result for ${accountDisplayName}:`, outcome);
      details.transactions += outcome.uploadedCount;
      // Whatever became of the sync to Monarch, and without any effect on it
      if (holder && !progressDialog.isCancelled()) {
        await holder.sendToSinks((step, status, message) =>
          progressDialog.updateStepStatus(accountId, step, status, message),
        );
      } else if (bankFacts && sendsToFistful && !progressDialog.isCancelled()) {
        await sendAccountWithProgress(
          bankFacts,
          api,
          { ...prepared.account, accountId },
          accountDisplayName,
          progressDialog.updateStepStatus,
          monarchId,
        );
      }

      if (!outcome.success) {
        if (progressDialog.isCancelled()) {
          result.cancelled = true;
          break;
        }
        result.failed += 1;
        details.problem ??= outcome.problem;
        if (closing) {
          progressDialog.updateStepStatus(accountId, CLOSE_STEP.key, 'skipped', 'Left open: the final sync failed');
        }
        continue;
      }
    }

    if (!closing) {
      result.success += 1;
      continue;
    }
    if (progressDialog.isCancelled()) {
      result.cancelled = true;
      break;
    }
    if (!prepared) progressDialog.initSteps(accountId, [CLOSE_STEP]);
    const outcome = await closeAccountWithProgress(integrationId, closing, progressDialog.updateStepStatus);
    closeOutcomes.push(outcome);
    if (outcome.status === 'failed') {
      result.failed += 1;
      details.problem ??= 'other';
    } else {
      result.closed += 1;
    }
  }

  progressDialog.hideCancel();
  progressDialog.showSummary({
    success: result.success,
    failed: result.failed,
    skipped: result.skipped,
    ...(result.closed > 0 ? { closed: result.closed } : {}),
  });
  reportClosures(closeOutcomes);
  return details;
}

/**
 * Map every account first, then sync them all in one progress dialog.
 *
 * Cancelling while mapping stops everything before any upload starts.
 * Cancelling during the sync stops after the current account. A failure in one
 * account never stops the others. Accounts to close come last, each after its
 * final sync if it gets one; when that fails the account stays open.
 */
export async function syncAccountsTogether({
  integrationId,
  manifest,
  hooks,
  source,
  api,
  accounts,
  startDate,
  closures = { closing: [], keptOpen: [] },
}: MultiAccountSyncParams): Promise<MultiAccountSyncResult> {
  const result: MultiAccountSyncResult = {
    success: 0,
    failed: 0,
    skipped: 0,
    closed: 0,
    cancelled: false,
  };

  const params = {
    integrationId,
    manifest,
    hooks,
    source,
    api,
    accounts,
    startDate,
    closures,
  };

  // The first sync waits here until the user signs in or skips
  const askedAboutFistful = await offerFistfulBeforeFirstSync();
  await offerSetupCopyBeforeSync();
  if (!(await openSetupBeforeSync())) {
    result.cancelled = true;
    return result;
  }
  await offerMigrationBeforeSync();
  const prepared = await prepareTasks(params, result);
  // Data is shared only from here on: the dialogs before can stay open for long
  if (prepared.tasks.length === 0) return result;
  const startedAt = Date.now();
  const details = await withReadCache(() => runTasks({ ...params, askedAboutFistful }, prepared, result));
  // Neither is awaited: the sync is over whatever becomes of them
  saveSetupAfterSync()
    .then(sendChangedAccounts)
    .then((isChanged) => (isChanged ? saveSetupAfterSync() : undefined))
    .catch((error) => debugLog('Could not save the setup after the sync:', error));
  shareSyncOutcome({
    institution: integrationId,
    result: describeResult(result),
    seconds: Math.round((Date.now() - startedAt) / 1000),
    accounts: result.success + result.closed,
    ...details,
  }).catch((error) => debugLog('Could not share how the sync went:', error));
  return result;
}

export default { syncAccountsTogether };
