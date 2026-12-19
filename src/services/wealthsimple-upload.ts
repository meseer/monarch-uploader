/**
 * Wealthsimple Upload Service
 * Handles uploading Wealthsimple account data to Monarch
 */

import { debugLog, getLookbackForInstitution, getTodayLocal, computeExtendedFromDate } from '../core/utils';
import type { CurrentBalance } from '../types/monarch';
import { WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES, WEALTHSIMPLE_PENDING_RECONCILIATION_TYPES, TRANSACTION_RETENTION_DEFAULTS } from '../core/config';
import { INTEGRATIONS } from '../core/integrationCapabilities';
import {
  buildBalanceChange, readStoredBalanceBaseline, type BalanceBaseline, type BalanceChangeData,
} from '../utils/balanceChange';
import toast from '../ui/toast';
import wealthsimpleApi from '../api/wealthsimple';
import {
  resolveWealthsimpleAccountMapping,
  uploadWealthsimpleBalance,
  markAccountAsSkipped,
  syncAccountListWithAPI,
  getAccountData,
  updateAccountInList,
  applyTransactionRetentionEviction,
  syncCreditLimit,
  type ConsolidatedAccount,
} from './wealthsimple/account';
import {
  fetchRawTransactions,
  executePendingReconciliationStep,
  executeTransactionSyncStep,
} from './wealthsimple/syncSteps';
import {
  getDefaultDateRange,
  extractDateFromISO,
  accountNeedsBalanceReconstruction,
  calculateCheckpointDate,
  getBalanceAtDate,
  reconstructBalanceFromTransactions,
} from './wealthsimple/balance';
import { isInvestmentAccount, processAccountPositions, processCashPositions } from './wealthsimple/positions';
import { fetchAndProcessTransactions, formatReconciliationMessage } from './wealthsimple/transactions';
import { fetchMonarchPendingTransactions, type FetchPendingResult } from './common/pendingReconciliation';
import { acquireSyncLock, type SyncLock } from './common/syncLock';
import {
  getAccountTypeDisplayName,
  getWealthsimpleSyncGroup,
  isSupportedWealthsimpleAccountType,
  WEALTHSIMPLE_SYNC_GROUP_LABELS,
  type WealthsimpleSyncGroup,
} from '../mappers/wealthsimple-account-types';
import { showDatePickerWithOptionsPromise } from '../ui/components/datePicker';
import { showProgressDialog } from '../ui/components/progressDialog';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface SyncResult {
  success: boolean;
  skipped?: boolean;
  cancelled?: boolean;
}

export interface ProgressDialog {
  updateStepStatus: (accountId: string, step: string, status: string, message: string) => void;
  updateProgress: (accountId: string, status: string, message: string) => void;
  updateBalanceChange: (accountId: string, data: BalanceChangeData) => void;
  initSteps: (accountId: string, steps: Array<{ key: string; name: string }>) => void;
  onCancel: (cb: () => void) => void;
  showSummary: (stats: { success: number; failed: number; skipped: number }) => void;
  hideCancel: () => void;
  close: () => void;
}

// ── Private helpers ───────────────────────────────────────────────────────────

/**
 * Create a balance checkpoint after first sync with reconstruction
 */
async function createBalanceCheckpoint(accountId: string, fromDate: string, toDate: string): Promise<boolean> {
  try {
    const accountData = getAccountData(accountId);
    if (!accountData) {
      debugLog(`Cannot create checkpoint: account ${accountId} not found`);
      return false;
    }

    const account = accountData.wealthsimpleAccount;
    const lookbackDays = getLookbackForInstitution('wealthsimple') as number;

    const checkpointDate = calculateCheckpointDate(toDate, lookbackDays, account.createdAt as string | undefined) as string | null;

    if (!checkpointDate) {
      debugLog('Failed to calculate checkpoint date');
      return false;
    }

    const transactions = await fetchAndProcessTransactions(accountData, fromDate, toDate, { skipCategorization: true }) as Array<{ date: string; amount: number }> | null;

    const balanceHistory = reconstructBalanceFromTransactions(transactions || [], fromDate, toDate, 0) as Array<{ date: string; amount: number }>;

    const checkpointBalance = getBalanceAtDate(balanceHistory, checkpointDate) as number | null;

    if (checkpointBalance === null) {
      debugLog(`Could not find balance at checkpoint date ${checkpointDate}`);
      return false;
    }

    updateAccountInList(accountId, {
      balanceCheckpoint: {
        date: checkpointDate,
        amount: checkpointBalance,
      },
    });

    debugLog(`Created balance checkpoint for account ${accountId}: ${checkpointDate} = ${checkpointBalance}`);
    return true;
  } catch (error: unknown) {
    debugLog('Error creating balance checkpoint:', error);
    return false;
  }
}

/**
 * Update balance checkpoint after subsequent sync
 */
async function updateBalanceCheckpoint(accountId: string, toDate: string, _currentBalance: CurrentBalance | null): Promise<boolean> {
  try {
    const accountData = getAccountData(accountId);
    if (!accountData) {
      debugLog(`Cannot update checkpoint: account ${accountId} not found`);
      return false;
    }

    const account = accountData.wealthsimpleAccount;
    const existingCheckpoint = accountData.balanceCheckpoint;

    if (!existingCheckpoint) {
      debugLog(`No existing checkpoint for account ${accountId}, cannot update`);
      return false;
    }

    const lookbackDays = getLookbackForInstitution('wealthsimple') as number;

    const newCheckpointDate = calculateCheckpointDate(toDate, lookbackDays, account.createdAt as string | undefined) as string | null;

    if (!newCheckpointDate) {
      debugLog('Failed to calculate new checkpoint date');
      return false;
    }

    const transactions = await fetchAndProcessTransactions(accountData, existingCheckpoint.date, toDate, { skipCategorization: true }) as Array<{ date: string; amount: number }> | null;

    const balanceHistory = reconstructBalanceFromTransactions(
      transactions || [],
      existingCheckpoint.date,
      toDate,
      existingCheckpoint.amount,
    ) as Array<{ date: string; amount: number }>;

    let newCheckpointBalance = getBalanceAtDate(balanceHistory, newCheckpointDate) as number | null;

    if (newCheckpointBalance === null) {
      debugLog(`Could not find balance at new checkpoint date ${newCheckpointDate}, using last reconstructed value`);
      if (balanceHistory && balanceHistory.length > 0) {
        const closestEntry = balanceHistory.find((entry) => entry.date <= newCheckpointDate);
        if (closestEntry) {
          newCheckpointBalance = closestEntry.amount;
        }
      }
    }

    if (newCheckpointBalance === null) {
      debugLog('Failed to determine new checkpoint balance');
      return false;
    }

    updateAccountInList(accountId, {
      balanceCheckpoint: {
        date: newCheckpointDate,
        amount: newCheckpointBalance,
      },
    });

    debugLog(`Updated balance checkpoint for account ${accountId}: ${newCheckpointDate} = ${newCheckpointBalance}`);
    return true;
  } catch (error: unknown) {
    debugLog('Error updating balance checkpoint:', error);
    return false;
  }
}

/**
 * Check if this is the first sync for an account that needs balance reconstruction
 */
function isFirstSyncNonInvestment(consolidatedAccount: ConsolidatedAccount): boolean {
  const account = consolidatedAccount.wealthsimpleAccount;
  const accountType = account?.type || '';

  if (!accountNeedsBalanceReconstruction(accountType)) {
    return false;
  }

  const hasLastSyncDate = Boolean(consolidatedAccount.lastSyncDate);
  const hasUploadedTransactions = consolidatedAccount.uploadedTransactions && consolidatedAccount.uploadedTransactions.length > 0;

  return !hasLastSyncDate && !hasUploadedTransactions;
}

/**
 * The balance a Wealthsimple account's previous sync uploaded, for the progress
 * dialog's change summary. Must be read before this sync saves its own balance.
 *
 * Versions that predate `lastSyncBalance` kept only `balanceCheckpoint`. For
 * investment accounts that is the balance saved by the last sync. Accounts with
 * balance reconstruction overwrite it with the balance at the start of the
 * lookback window, which is not a previous sync's balance, so it is not used.
 */
function readWealthsimpleBalanceBaseline(
  consolidatedAccount: ConsolidatedAccount,
  accountType: string,
): BalanceBaseline | null {
  const stored = readStoredBalanceBaseline(consolidatedAccount);
  if (stored) return stored;
  if (accountNeedsBalanceReconstruction(accountType)) return null;
  const checkpoint = consolidatedAccount.balanceCheckpoint;
  if (typeof checkpoint?.amount !== 'number' || !checkpoint.date) return null;
  return { date: checkpoint.date, amount: checkpoint.amount };
}

/**
 * Upload the account's balance and report the change to the progress dialog.
 * The change goes out without a transaction count; the caller adds it once the
 * transactions are uploaded.
 */
async function executeWealthsimpleBalanceStep({
  accountId, monarchAccountId, accountType, fromDate, toDate, currentBalance,
  reconstructBalance, balanceBaseline, progressDialog,
}: {
  accountId: string;
  monarchAccountId: string;
  accountType: string;
  fromDate: string;
  toDate: string;
  currentBalance: CurrentBalance | null;
  reconstructBalance: boolean;
  balanceBaseline: BalanceBaseline | null;
  progressDialog: ProgressDialog;
}): Promise<{ success: boolean; balanceChange: BalanceChangeData | null }> {
  progressDialog.updateStepStatus(accountId, 'balance', 'processing', 'Uploading balance');

  const success = await uploadWealthsimpleBalance(
    accountId, monarchAccountId, fromDate, toDate, currentBalance, reconstructBalance,
  );
  if (!success) {
    progressDialog.updateStepStatus(accountId, 'balance', 'error', 'Upload failed');
    return { success: false, balanceChange: null };
  }

  const daysUploaded = calculateDaysBetween(fromDate, toDate);
  progressDialog.updateStepStatus(accountId, 'balance', 'success', formatBalanceMessage(currentBalance?.amount, daysUploaded));
  if (typeof currentBalance?.amount !== 'number') return { success: true, balanceChange: null };

  const summaryAccountType = isInvestmentAccount(accountType)
    ? 'investment'
    : (accountType === 'CREDIT_CARD' ? 'credit' : 'cash');
  const balanceChange = buildBalanceChange({
    previous: balanceBaseline, newBalance: currentBalance.amount, accountType: summaryAccountType,
  });
  progressDialog.updateBalanceChange(accountId, balanceChange);
  return { success: true, balanceChange };
}

/**
 * Calculate number of days between two dates
 */
function calculateDaysBetween(fromDate: string, toDate: string): number {
  const from = new Date(fromDate);
  const to = new Date(toDate);
  const diffTime = Math.abs(to.getTime() - from.getTime());
  return Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
}

/** Result of the Phase 1 Monarch pending fetch */
interface Phase1Outcome {
  /** Phase 1 result, or null when the fetch failed */
  result: FetchPendingResult | null;
  /** Error message when the fetch failed, otherwise null */
  error: string | null;
  /** Fetch start date, possibly extended to cover old pending transactions */
  fromDate: string;
}

/**
 * Phase 1: Fetch Monarch pending transactions before the Wealthsimple fetch.
 *
 * Runs first so the source fetch window can be extended to cover the oldest
 * pending transaction. Failures are returned (not thrown) so the caller can
 * report the pending reconciliation step as an error while still syncing
 * balance/positions.
 *
 * @param accountId - Wealthsimple account ID (for logging)
 * @param monarchAccountId - Monarch account ID
 * @param fromDate - Current fetch start date
 * @param retentionDays - Account transaction retention window in days
 * @returns Phase 1 outcome with the (possibly extended) fromDate
 */
async function executePhase1PendingFetch(
  accountId: string,
  monarchAccountId: string,
  fromDate: string,
  retentionDays: number,
): Promise<Phase1Outcome> {
  try {
    debugLog(`[ws-upload] Phase 1: Fetching Monarch pending txs for ${accountId} (retentionDays=${retentionDays})`);
    const result = await fetchMonarchPendingTransactions(monarchAccountId, retentionDays);

    let effectiveFromDate = fromDate;
    if (result.oldestPendingDate) {
      const extendedFromDate = computeExtendedFromDate(fromDate, result.oldestPendingDate, retentionDays);
      if (extendedFromDate !== fromDate) {
        debugLog(`[ws-upload] Extended fetch window from ${fromDate} to ${extendedFromDate} (oldest pending: ${result.oldestPendingDate})`);
        effectiveFromDate = extendedFromDate;
      }
    }

    return { result, error: null, fromDate: effectiveFromDate };
  } catch (phase1Error: unknown) {
    const message = (phase1Error as Error).message || 'Failed to fetch pending transactions';
    debugLog('[ws-upload] Phase 1 error (reported on pending step, sync continues):', phase1Error);
    return { result: null, error: message, fromDate };
  }
}

/**
 * Format balance message for display in step status
 */
function formatBalanceMessage(balance: number | undefined | null, daysUploaded: number): string {
  const parts: string[] = [];

  if (balance !== undefined && balance !== null) {
    const formattedBalance = `$${Math.abs(balance).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    parts.push(formattedBalance);
  }

  if (daysUploaded && daysUploaded > 1) {
    parts.push(`${daysUploaded} days`);
  }

  return parts.length > 0 ? parts.join(' | ') : 'Uploaded';
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Build the list of sync steps for a Wealthsimple account
 */
export function buildSyncStepsForAccount(consolidatedAccount: ConsolidatedAccount): Array<{ key: string; name: string }> {
  const steps: Array<{ key: string; name: string }> = [];
  const accountType = consolidatedAccount.wealthsimpleAccount?.type || '';

  if (accountType === 'CREDIT_CARD') {
    steps.push({ key: 'creditLimit', name: 'Credit limit sync' });
  }

  // Pending reconciliation runs BEFORE transaction upload so settled transaction
  // IDs land in the dedup store and the settled version is not re-uploaded.
  if (WEALTHSIMPLE_PENDING_RECONCILIATION_TYPES.has(accountType)) {
    steps.push({ key: 'pendingReconciliation', name: 'Pending reconciliation' });
  }

  // Balance goes before transactions, as in every integration
  steps.push({ key: 'balance', name: 'Balance upload' });

  if (WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has(accountType)) {
    steps.push({ key: 'transactions', name: 'Transaction sync' });
  } else if (!isSupportedWealthsimpleAccountType(accountType)) {
    // Shown as skipped so the dialog says why only the balance was uploaded
    steps.push({ key: 'unsupportedType', name: 'Transaction sync' });
  }

  if (isInvestmentAccount(accountType)) {
    steps.push({ key: 'positions', name: 'Position sync' });
  }

  if (isInvestmentAccount(accountType)) {
    steps.push({ key: 'cashSync', name: 'Cash sync' });
  }

  return steps;
}

/** An account a bulk sync leaves out, with the reason shown in the dialog */
interface SkippedAccount {
  account: ConsolidatedAccount;
  reason: string;
}

/**
 * Show an account's sync steps in the dialog. For an unsupported type, the
 * transaction step is marked skipped up front with the raw type, so the user
 * can tell why only the balance is uploaded.
 */
export function initSyncSteps(
  progressDialog: Pick<ProgressDialog, 'initSteps' | 'updateStepStatus'>,
  consolidatedAccount: ConsolidatedAccount,
): void {
  const { id, type } = consolidatedAccount.wealthsimpleAccount;
  const steps = buildSyncStepsForAccount(consolidatedAccount);
  progressDialog.initSteps(id, steps);
  if (steps.some((step) => step.key === 'unsupportedType')) {
    progressDialog.updateStepStatus(id, 'unsupportedType', 'skipped', `Unsupported account type: ${type}`);
  }
}

interface AccountSelection {
  accountsToSync: ConsolidatedAccount[];
  /** Accounts listed in the dialog as skipped: sync turned off, or a type no group covers */
  skippedAccounts: SkippedAccount[];
}

/**
 * Accounts of a type the uploader cannot map belong to no sync group, so a
 * group sync never reaches them. They are listed as skipped so the user can
 * see they exist rather than have them silently left out.
 */
function findUnsupportedAccounts(accounts: ConsolidatedAccount[], group: WealthsimpleSyncGroup | null): SkippedAccount[] {
  if (!group) return [];
  return accounts
    .filter((acc) => acc.syncEnabled !== false && !isSupportedWealthsimpleAccountType(acc.wealthsimpleAccount.type))
    .map((account) => ({ account, reason: 'Unsupported account type' }));
}

/**
 * Pick the accounts a bulk sync should process: those in the requested group
 * (all groups when null) that are not marked as skipped. Returns null, after
 * telling the user why, when nothing is left to sync.
 */
function selectAccountsToSync(
  accounts: ConsolidatedAccount[],
  group: WealthsimpleSyncGroup | null,
): AccountSelection | null {
  const inScope = group
    ? accounts.filter((acc) => getWealthsimpleSyncGroup(acc.wealthsimpleAccount.type) === group)
    : accounts;

  if (group && inScope.length === 0) {
    toast.show(`No ${WEALTHSIMPLE_SYNC_GROUP_LABELS[group]} accounts found`, 'info');
    return null;
  }

  const accountsToSync = inScope.filter((acc) => acc.syncEnabled !== false);
  const skippedAccounts: SkippedAccount[] = [
    ...inScope
      .filter((acc) => acc.syncEnabled === false)
      .map((account) => ({ account, reason: 'Sync turned off' })),
    ...findUnsupportedAccounts(accounts, group),
  ];

  if (skippedAccounts.length > 0) {
    debugLog(`Skipping ${skippedAccounts.length} account(s):`, skippedAccounts.map((s) => ({
      id: s.account.wealthsimpleAccount.id,
      type: s.account.wealthsimpleAccount.type,
      reason: s.reason,
    })));
  }

  if (accountsToSync.length === 0) {
    const scope = group ? `${WEALTHSIMPLE_SYNC_GROUP_LABELS[group]} accounts` : 'accounts';
    toast.show(`All ${scope} are marked as skipped`, group ? 'info' : 'debug');
    return null;
  }

  return { accountsToSync, skippedAccounts };
}

/** Dialog row for an account: its name, plus its type so unsupported ones stand out */
function toDialogAccount(acc: ConsolidatedAccount): { key: string; nickname?: string; name: string; typeLabel: string } {
  const account = acc.wealthsimpleAccount;
  return {
    key: account.id,
    nickname: account.nickname,
    name: account.nickname || account.id,
    typeLabel: getAccountTypeDisplayName(account.type),
  };
}

/** Mark the skipped accounts' rows; the reason names the type when it is unsupported */
function showSkippedAccounts(progressDialog: ProgressDialog, skippedAccounts: SkippedAccount[]): void {
  for (const { account, reason } of skippedAccounts) {
    const { id, type } = account.wealthsimpleAccount;
    const message = isSupportedWealthsimpleAccountType(type) ? reason : `${reason}: ${type}`;
    progressDialog.updateProgress(id, 'skipped', message);
  }
}

/**
 * Upload Wealthsimple accounts to Monarch: every account, or only those in
 * `group` when one is given.
 */
export async function uploadAllWealthsimpleAccountsToMonarch(
  group: WealthsimpleSyncGroup | null = null,
): Promise<void> {
  let progressDialog: ProgressDialog | null = null;
  let isCancelled = false;

  try {
    debugLog(`Starting fetch of all Wealthsimple accounts (group: ${group ?? 'all'})...`);

    const accounts = await syncAccountListWithAPI();

    if (!accounts || accounts.length === 0) {
      toast.show('No Wealthsimple accounts found', 'debug');
      return;
    }

    const selection = selectAccountsToSync(accounts, group);
    if (!selection) return;
    const { accountsToSync, skippedAccounts } = selection;

    debugLog(`Processing ${accountsToSync.length} Wealthsimple account(s):`, accountsToSync);

    const accountsForDialog = [...accountsToSync, ...skippedAccounts.map((s) => s.account)].map(toDialogAccount);

    const dialogTitle = group
      ? `Uploading Wealthsimple ${WEALTHSIMPLE_SYNC_GROUP_LABELS[group]} Accounts to Monarch`
      : 'Uploading Wealthsimple Accounts to Monarch';
    progressDialog = showProgressDialog(accountsForDialog, dialogTitle) as ProgressDialog;

    progressDialog.onCancel(() => {
      debugLog('Upload cancellation requested');
      isCancelled = true;
      toast.show('Upload cancelled by user', 'info');
    });
    showSkippedAccounts(progressDialog, skippedAccounts);

    const accountsForBalanceFetch = accountsToSync.map((acc) => ({
      id: acc.wealthsimpleAccount.id,
      type: acc.wealthsimpleAccount.type,
      currency: (acc.wealthsimpleAccount as { currency?: string }).currency,
    }));
    debugLog('Fetching balances for all accounts...');
    const balanceResult = (await wealthsimpleApi.fetchAccountBalances(accountsForBalanceFetch)) as {
      success: boolean;
      error?: string;
      balances: Map<string, CurrentBalance | null>;
    };

    if (!balanceResult.success) {
      debugLog('Failed to fetch account balances:', balanceResult.error);
      toast.show('Failed to fetch account balances. Please try again.', 'error');
      progressDialog.hideCancel();
      progressDialog.close();
      return;
    }

    const stats = { success: 0, failed: 0, total: accountsToSync.length };
    let skippedDuringSync = 0;
    let balanceUnavailableCount = 0;

    for (const consolidatedAccount of accountsToSync) {
      if (isCancelled) {
        debugLog('Upload cancelled, stopping account processing');
        break;
      }

      const account = consolidatedAccount.wealthsimpleAccount;

      initSyncSteps(progressDialog, consolidatedAccount);

      const currentBalance = balanceResult.balances.get(account.id);

      if (currentBalance === null || currentBalance === undefined) {
        debugLog(`Skipping account ${account.id} (${account.nickname}) - balance unavailable`);
        progressDialog.updateStepStatus(account.id, 'balance', 'error', 'Balance unavailable');
        balanceUnavailableCount += 1;
        continue;
      }

      const { fromDate, toDate } = getDefaultDateRange(consolidatedAccount) as { fromDate: string; toDate: string };
      debugLog(`Using date range for ${account.nickname}: ${fromDate} to ${toDate}`);

      if (isCancelled) break;

      const result = await uploadWealthsimpleAccountToMonarchWithSteps(
        consolidatedAccount,
        fromDate,
        toDate,
        currentBalance,
        progressDialog,
      );

      if (result && result.cancelled) {
        debugLog('Sync cancelled by user, stopping processing');
        isCancelled = true;
        break;
      }

      if (result && result.skipped) {
        skippedDuringSync += 1;
        continue;
      }

      if (result && result.success) {
        stats.success += 1;
      } else {
        stats.failed += 1;
      }
    }

    const totalSkipped = skippedAccounts.length + skippedDuringSync;
    const totalFailed = stats.failed + balanceUnavailableCount;
    progressDialog.showSummary({
      success: stats.success,
      failed: totalFailed,
      skipped: totalSkipped,
    });
    progressDialog.hideCancel();

    if (isCancelled) {
      toast.show('Upload process was cancelled', 'info');
    } else if (totalFailed === 0 && totalSkipped === 0) {
      const scope = group ? `${WEALTHSIMPLE_SYNC_GROUP_LABELS[group]} ` : '';
      toast.show(`Successfully uploaded all ${stats.success} Wealthsimple ${scope}account(s)`, 'info');
    } else if (stats.success > 0) {
      const parts: string[] = [];
      if (stats.success > 0) parts.push(`${stats.success} uploaded`);
      if (stats.failed > 0) parts.push(`${stats.failed} failed`);
      if (balanceUnavailableCount > 0) parts.push(`${balanceUnavailableCount} balance unavailable`);
      if (totalSkipped > 0) parts.push(`${totalSkipped} skipped`);
      toast.show(parts.join(', '), totalFailed > 0 ? 'warning' : 'info');
    }
  } catch (error: unknown) {
    debugLog('Error fetching Wealthsimple accounts:', error);
    toast.show(`Error fetching accounts: ${(error as Error).message}`, 'error');

    if (progressDialog) {
      progressDialog.hideCancel();
    }
  }
}

/**
 * Upload a single Wealthsimple account to Monarch with step-by-step progress tracking
 */
export async function uploadWealthsimpleAccountToMonarchWithSteps(
  consolidatedAccount: ConsolidatedAccount,
  fromDate: string,
  toDate: string,
  currentBalance: CurrentBalance,
  progressDialog: ProgressDialog,
): Promise<SyncResult> {
  const account = consolidatedAccount.wealthsimpleAccount;
  const accountType = account?.type || '';
  // Captured before any step below saves this sync's balance.
  const balanceBaseline = readWealthsimpleBalanceBaseline(consolidatedAccount, accountType);
  let syncLock: SyncLock | null = null;

  try {
    // Held for the whole sync: an overlapping sync of this account would read
    // the same dedup store and upload the same transactions a second time.
    syncLock = acquireSyncLock(INTEGRATIONS.WEALTHSIMPLE, account.id);

    debugLog(`Uploading Wealthsimple account ${account.id} to Monarch with step tracking...`);

    const mappingResult = await resolveWealthsimpleAccountMapping(consolidatedAccount, currentBalance);

    if (mappingResult && (mappingResult as { skipped?: boolean }).skipped) {
      debugLog(`User skipped account ${account.id}`);
      markAccountAsSkipped(account.id, true);
      const firstStep = WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has(accountType) ? 'transactions' : 'balance';
      progressDialog.updateStepStatus(account.id, firstStep, 'skipped', 'Skipped by user');
      return { success: false, skipped: true };
    }

    if (mappingResult && (mappingResult as { cancelled?: boolean }).cancelled) {
      debugLog('User cancelled sync');
      const firstStep = WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has(accountType) ? 'transactions' : 'balance';
      progressDialog.updateStepStatus(account.id, firstStep, 'error', 'Cancelled');
      return { success: false, cancelled: true };
    }

    if (!mappingResult) {
      debugLog('Account mapping cancelled by user');
      const firstStep = WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has(accountType) ? 'transactions' : 'balance';
      progressDialog.updateStepStatus(account.id, firstStep, 'error', 'Cancelled');
      return { success: false, cancelled: true };
    }

    const monarchAccount = mappingResult as { id: string; displayName: string; isManual?: boolean; manualInvestmentsTrackingMethod?: string; [key: string]: unknown };

    let actualFromDate = fromDate;
    let reconstructBalance = false;

    if (isFirstSyncNonInvestment(consolidatedAccount)) {
      debugLog('First sync for non-investment account detected, showing date picker with reconstruction option');

      const accountCreatedAt = account.createdAt as string | undefined;
      let defaultDate = fromDate;

      if (accountCreatedAt) {
        const createdDateStr = extractDateFromISO(accountCreatedAt) as string | null;
        if (createdDateStr) {
          defaultDate = createdDateStr;
        }
      }

      const datePickerResult = await showDatePickerWithOptionsPromise(
        defaultDate,
        `Select the start date for syncing "${account.nickname || account.id}". Default is the account creation date.`,
        {
          showReconstructCheckbox: true,
          reconstructCheckedByDefault: true,
        },
      ) as { date: string; reconstructBalance: boolean } | null;

      if (!datePickerResult) {
        debugLog('User cancelled date selection');
        const firstStep = WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has(accountType) ? 'transactions' : 'balance';
        progressDialog.updateStepStatus(account.id, firstStep, 'error', 'Date selection cancelled');
        return { success: false, cancelled: true };
      }

      actualFromDate = datePickerResult.date;
      reconstructBalance = datePickerResult.reconstructBalance;
    }

    // Step 0: Credit limit sync, first as in every integration
    if (accountType === 'CREDIT_CARD') {
      progressDialog.updateStepStatus(account.id, 'creditLimit', 'processing', 'Syncing credit limit');

      const updatedConsolidatedAccount = getAccountData(account.id);
      if (updatedConsolidatedAccount) {
        const creditLimitSuccess = await syncCreditLimit(updatedConsolidatedAccount, monarchAccount.id);
        if (creditLimitSuccess) {
          const refreshedAccount = getAccountData(account.id);
          const creditLimit = refreshedAccount?.lastSyncedCreditLimit;
          const message = creditLimit ? `$${(creditLimit as number).toLocaleString()}` : 'Synced';
          progressDialog.updateStepStatus(account.id, 'creditLimit', 'success', message);
        } else {
          progressDialog.updateStepStatus(account.id, 'creditLimit', 'error', 'Sync failed');
        }
      } else {
        progressDialog.updateStepStatus(account.id, 'creditLimit', 'skipped', 'Account data unavailable');
      }
    }

    // Phase 1: Fetch Monarch pending transactions BEFORE source fetch
    // This allows us to extend the source fetch window to cover old pending transactions
    const needsReconciliation = WEALTHSIMPLE_PENDING_RECONCILIATION_TYPES.has(accountType);
    let phase1Result: FetchPendingResult | null = null;
    let phase1Error: string | null = null;

    if (needsReconciliation) {
      const retentionDays = consolidatedAccount.transactionRetentionDays ?? TRANSACTION_RETENTION_DEFAULTS.DAYS;
      const phase1 = await executePhase1PendingFetch(account.id, monarchAccount.id, actualFromDate, retentionDays);
      phase1Result = phase1.result;
      phase1Error = phase1.error;
      actualFromDate = phase1.fromDate;
    }

    // Step 1: Fetch raw Wealthsimple transactions (using potentially extended actualFromDate)
    let rawWealthsimpleTransactions: unknown[] = [];
    // A failed fetch also yields an empty list, so reconciliation must be told
    // which of the two happened before it deletes anything.
    let sourceFetchFailed = false;
    let sourceFetchError: string | null = null;
    const supportsTransactions = WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has(accountType);

    if (supportsTransactions) {
      const rawFetch = await fetchRawTransactions(account.id, actualFromDate, progressDialog);
      rawWealthsimpleTransactions = rawFetch.transactions;
      sourceFetchFailed = rawFetch.fetchFailed;
      sourceFetchError = rawFetch.fetchFailed ? (rawFetch.error || 'Failed to fetch transactions') : null;
      // The upload waits for the balance step, so the step is not running meanwhile
      progressDialog.updateStepStatus(account.id, 'transactions', 'pending', '');
    }

    // Step 2: Pending reconciliation (Phase 2) — MUST run BEFORE the transaction upload
    // so settled transaction IDs are recorded in the dedup store and the settled
    // version is not uploaded to Monarch as a brand-new duplicate.
    if (needsReconciliation) {
      try {
        const reconciliationResult = await executePendingReconciliationStep({
          accountId: account.id,
          accountType,
          phase1Result,
          phase1Error,
          rawTransactions: rawWealthsimpleTransactions,
          sourceFetchFailed,
          stripStoreNumbers: consolidatedAccount.stripStoreNumbers !== false,
          progressDialog,
        });

        // Phase 1 failures already report their own error status
        if (phase1Result) {
          const reconciliationMessage = formatReconciliationMessage(reconciliationResult);
          const reconciliationStatus = reconciliationResult.success ? 'success' : 'error';
          progressDialog.updateStepStatus(account.id, 'pendingReconciliation', reconciliationStatus, reconciliationMessage);
        }
      } catch (reconciliationError: unknown) {
        debugLog('Error during pending transaction reconciliation:', reconciliationError);
        progressDialog.updateStepStatus(account.id, 'pendingReconciliation', 'error', (reconciliationError as Error).message);
      }
    }

    // Step 3: Balance upload, before any transaction is uploaded. A failure
    // does not stop the rest: transactions still sync, and lastSyncDate holds.
    const balanceStep = await executeWealthsimpleBalanceStep({
      accountId: account.id,
      monarchAccountId: monarchAccount.id,
      accountType,
      fromDate: actualFromDate,
      toDate,
      currentBalance,
      reconstructBalance,
      balanceBaseline,
      progressDialog,
    });
    const balanceSuccess = balanceStep.success;

    // Step 4: Transaction sync (skips IDs recorded by reconciliation above)
    let transactionsSyncedCount = 0;
    let transactionsFailed = false;

    if (supportsTransactions) {
      const txStepResult = await executeTransactionSyncStep({
        accountId: account.id,
        monarchAccountId: monarchAccount.id,
        fromDate: actualFromDate,
        toDate,
        rawTransactions: rawWealthsimpleTransactions,
        fetchError: sourceFetchError,
        progressDialog,
      });
      transactionsSyncedCount = txStepResult.synced;
      transactionsFailed = txStepResult.failed;
    }

    // The count is known only now; the dialog shows the change once the
    // account's steps are done, so this replaces it before then.
    if (balanceStep.balanceChange) {
      progressDialog.updateBalanceChange(account.id, {
        ...balanceStep.balanceChange, transactionCount: transactionsSyncedCount,
      });
    }

    // Step 5: Position sync (for investment accounts only)
    if (isInvestmentAccount(accountType)) {
      if (monarchAccount.isManual && monarchAccount.manualInvestmentsTrackingMethod !== 'holdings') {
        progressDialog.updateStepStatus(account.id, 'positions', 'skipped', 'Manual accounts without holdings tracking');
        debugLog(`Skipping position sync for ${account.id} - Monarch account is manual without holdings tracking`);
      } else {
        progressDialog.updateStepStatus(account.id, 'positions', 'processing', 'Syncing positions...');

        try {
          const positionsResult = await processAccountPositions(
            account.id,
            account.nickname || account.id,
            monarchAccount.id,
            progressDialog,
            accountType,
          );

          if (positionsResult.success) {
            let statusMsg = `${positionsResult.positionsProcessed} synced`;
            if (positionsResult.mappingsAutoRepaired > 0) statusMsg += `, ${positionsResult.mappingsAutoRepaired} repaired`;
            if (positionsResult.holdingsRemoved > 0) statusMsg += `, ${positionsResult.holdingsRemoved} deleted`;
            progressDialog.updateStepStatus(account.id, 'positions', 'success', statusMsg);
          } else {
            const errorMsg = positionsResult.error || 'Sync failed';
            progressDialog.updateStepStatus(account.id, 'positions', 'error', errorMsg);
          }
        } catch (positionsError: unknown) {
          debugLog('Error during position sync:', positionsError);
          progressDialog.updateStepStatus(account.id, 'positions', 'error', (positionsError as Error).message);
        }
      }
    }

    // Step 6: Cash sync (for investment accounts only)
    if (isInvestmentAccount(accountType)) {
      if (monarchAccount.isManual && monarchAccount.manualInvestmentsTrackingMethod !== 'holdings') {
        progressDialog.updateStepStatus(account.id, 'cashSync', 'skipped', 'Manual accounts without holdings tracking');
        debugLog(`Skipping cash sync for ${account.id} - Monarch account is manual without holdings tracking`);
      } else {
        progressDialog.updateStepStatus(account.id, 'cashSync', 'processing', 'Syncing cash balances...');

        try {
          const cashResult = await processCashPositions(
            account.id,
            account.nickname || account.id,
            monarchAccount.id,
            progressDialog,
          );

          if (cashResult.success) {
            let statusMsg: string;
            if (cashResult.cashSynced === 0 && cashResult.cashSkipped === 0) statusMsg = 'No cash balances';
            else if (cashResult.cashSkipped === 0) statusMsg = `${cashResult.cashSynced} currency synced`;
            else statusMsg = `${cashResult.cashSynced} synced, ${cashResult.cashSkipped} skipped`;
            progressDialog.updateStepStatus(account.id, 'cashSync', 'success', statusMsg);
          } else {
            const errorMsg = cashResult.error || 'Sync failed';
            progressDialog.updateStepStatus(account.id, 'cashSync', 'error', errorMsg);
          }
        } catch (cashError: unknown) {
          debugLog('Error during cash sync:', cashError);
          progressDialog.updateStepStatus(account.id, 'cashSync', 'error', (cashError as Error).message);
        }
      }
    }

    // Update lastSyncDate after successful sync. When transactions failed it
    // stays put: the next sync starts from it, so the missed window is retried
    // instead of falling outside the lookback.
    if (balanceSuccess) {
      const todayDate = getTodayLocal() as string;

      updateAccountInList(account.id, {
        ...(transactionsFailed ? {} : { lastSyncDate: toDate }),
        balanceCheckpoint: {
          date: todayDate,
          amount: currentBalance?.amount,
        },
        // Baseline for the next sync's balance change summary. Unlike the
        // checkpoint, reconstruction below never moves it.
        ...(typeof currentBalance?.amount === 'number'
          ? { lastSyncBalance: currentBalance.amount, lastSyncBalanceDate: todayDate }
          : {}),
      });
      debugLog(transactionsFailed
        ? `Kept lastSyncDate for account ${account.id}: transactions failed`
        : `Updated lastSyncDate and balance checkpoint for account ${account.id} to ${toDate}`);

      if (accountNeedsBalanceReconstruction(accountType) && reconstructBalance) {
        await createBalanceCheckpoint(account.id, actualFromDate, toDate);
      } else if (accountNeedsBalanceReconstruction(accountType) && consolidatedAccount.balanceCheckpoint) {
        await updateBalanceCheckpoint(account.id, toDate, currentBalance);
      }

      applyTransactionRetentionEviction(account.id);
    }

    return { success: balanceSuccess };
  } catch (error: unknown) {
    debugLog(`Error uploading Wealthsimple account ${account.id}:`, error);
    // Mirror the step ordering used above: transaction-capable accounts report
    // errors against the 'transactions' step, everything else against 'balance'.
    const firstStep = WEALTHSIMPLE_TRANSACTION_SUPPORTED_TYPES.has(accountType) ? 'transactions' : 'balance';
    progressDialog.updateStepStatus(account.id, firstStep, 'error', (error as Error).message);
    return { success: false };
  } finally {
    syncLock?.release();
  }
}

/**
 * Get the last upload date for an account
 */
export function getLastUploadDate(accountId: string): string | null {
  const accountData = getAccountData(accountId);
  return accountData?.lastSyncDate || null;
}

/**
 * Clear last upload date for an account
 */
export function clearLastUploadDate(accountId: string): void {
  updateAccountInList(accountId, { lastSyncDate: null });
}

