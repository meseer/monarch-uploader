/**
 * Balance Upload Service
 *
 * Generic balance CSV generation and upload logic for any integration.
 * Handles single-day balance uploads, balance history CSV generation,
 * and the common invertBalance pattern used by credit card integrations.
 *
 * @module services/common/balanceUpload
 */

import { debugLog, getTodayLocal } from '../../core/utils';
import monarchApi from '../../api/monarch';
import accountService from './accountService';
import {
  buildBalanceChange,
  readStoredBalanceBaseline,
  type BalanceChangeData,
  type BalanceSummaryType,
} from '../../utils/balanceChange';

/**
 * Generate CSV content for a single-day balance upload.
 *
 * @param {number} balance - Balance value (already adjusted for Monarch sign convention)
 * @param {string} accountName - Account display name for the CSV
 * @param {string} [date] - Date in YYYY-MM-DD format (defaults to today)
 * @returns {string} CSV content ready for Monarch upload
 */
export function generateBalanceCSV(balance: number, accountName: string, date?: string): string {
  const dateStr = date || getTodayLocal();
  let csvContent = '"Date","Total Equity","Account Name"\n';
  csvContent += `"${dateStr}","${balance}","${accountName}"\n`;
  return csvContent;
}

/**
 * Generate CSV content for a multi-day balance history upload.
 *
 * @param {Array<{date: string, amount: number}>} balanceHistory - Array of daily balance entries
 * @param {string} accountName - Account display name for the CSV
 * @returns {string} CSV content ready for Monarch upload
 */
export function generateBalanceHistoryCSV(
  balanceHistory: Array<{ date: string; amount: number }>,
  accountName: string,
): string {
  let csvContent = '"Date","Total Equity","Account Name"\n';
  balanceHistory.forEach((entry) => {
    csvContent += `"${entry.date}","${entry.amount}","${accountName}"\n`;
  });
  return csvContent;
}

/**
 * Apply the invertBalance transformation to a raw balance value.
 *
 * Credit card integrations typically report balance as positive (amount owed),
 * but Monarch expects negative for liabilities. The default behavior negates the
 * balance. When invertBalance is enabled (for manual accounts), an additional
 * negation cancels the default, resulting in the original positive value.
 *
 * @param {number} rawBalance - Raw balance from the source institution
 * @param {boolean} invertBalance - Whether the invertBalance setting is enabled
 * @returns {number} Balance adjusted for Monarch's sign convention
 */
export function applyBalanceSign(rawBalance: number | null | undefined, invertBalance: boolean = false): number | null {
  if (rawBalance === null || rawBalance === undefined) return null;
  // Default: negate (positive owed → Monarch negative liability)
  // invertBalance=true: additional negate cancels default → stays positive
  return invertBalance ? rawBalance : -rawBalance;
}

/**
 * Upload a single-day balance to Monarch.
 *
 * @param {Object} params - Upload parameters
 * @param {string} params.monarchAccountId - Monarch account ID
 * @param {number} params.balance - Balance value (already Monarch-adjusted)
 * @param {string} params.accountName - Account display name for CSV
 * @param {string} [params.date] - Date in YYYY-MM-DD format (defaults to today)
 * @returns {Promise<boolean>} True if upload succeeded
 */
export async function uploadSingleDayBalance({
  monarchAccountId,
  balance,
  accountName,
  date,
}: {
  monarchAccountId: string;
  balance: number;
  accountName: string;
  date?: string;
}): Promise<boolean> {
  const dateStr = date || getTodayLocal();
  const balanceCSV = generateBalanceCSV(balance, accountName, dateStr);
  return monarchApi.uploadBalance(monarchAccountId, balanceCSV, dateStr, dateStr);
}

/**
 * Upload a multi-day balance history to Monarch.
 *
 * @param {Object} params - Upload parameters
 * @param {string} params.monarchAccountId - Monarch account ID
 * @param {Array<{date: string, amount: number}>} params.balanceHistory - Daily balance entries
 * @param {string} params.accountName - Account display name for CSV
 * @param {string} params.fromDate - Start date for the upload range
 * @param {string} params.toDate - End date for the upload range
 * @returns {Promise<boolean>} True if upload succeeded
 */
export async function uploadBalanceHistory({
  monarchAccountId,
  balanceHistory,
  accountName,
  fromDate,
  toDate,
}: {
  monarchAccountId: string;
  balanceHistory: Array<{ date: string; amount: number }>;
  accountName: string;
  fromDate: string;
  toDate: string;
}): Promise<boolean> {
  const balanceCSV = generateBalanceHistoryCSV(balanceHistory, accountName);
  return monarchApi.uploadBalance(monarchAccountId, balanceCSV, fromDate, toDate);
}

/**
 * Execute the full balance upload step for a credit-card-style integration.
 *
 * Handles both first-sync (with optional balance reconstruction) and
 * subsequent single-day uploads. Manages invertBalance, progress updates,
 * and lastUploadDate persistence.
 *
 * @param {Object} params - Upload parameters
 * @param {string} params.integrationId - Integration identifier
 * @param {string} params.sourceAccountId - Source institution account ID
 * @param {string} params.monarchAccountId - Monarch account ID
 * @param {string} params.accountName - Display name for CSV
 * @param {number|null} params.currentBalance - Current raw balance from source
 * @param {boolean} params.invertBalance - Whether invertBalance setting is on
 * @param {boolean} params.reconstructBalance - Whether to reconstruct balance history
 * @param {Array<{date: string, amount: number}>|null} params.balanceHistory - Pre-built history (if reconstructing)
 * @param {string} params.fromDate - Start date for reconstruction range
 * @param {string} [params.summaryAccountType] - How the progress dialog summarizes the account
 * @param {Object} [params.progressDialog] - Optional progress dialog
 * @returns {Promise<{success: boolean, message: string, monarchBalance: number|null}>} Upload result,
 *   with the reported balance change after a successful upload. The step never
 *   moves `lastSyncDate`: it runs before transactions, so only the caller knows
 *   whether the whole sync succeeded.
 */
interface ExecuteBalanceUploadParams {
  integrationId: string;
  sourceAccountId: string;
  monarchAccountId: string;
  accountName: string;
  currentBalance: number | null | undefined;
  invertBalance?: boolean;
  reconstructBalance?: boolean;
  balanceHistory?: Array<{ date: string; amount: number }> | null;
  fromDate?: string;
  summaryAccountType?: BalanceSummaryType;
  /** Leave the stored baseline alone: the next sync still has to fill the days since it */
  keepBaseline?: boolean;
  progressDialog?: {
    updateStepStatus: (...args: unknown[]) => void;
    updateBalanceChange: (...args: unknown[]) => void;
  } | null;
}

export interface BalanceUploadResult {
  success: boolean;
  message: string;
  monarchBalance: number | null;
  /** The change reported to the progress dialog, set after a successful upload */
  balanceChange?: BalanceChangeData;
}

export async function executeBalanceUploadStep({
  integrationId,
  sourceAccountId,
  monarchAccountId,
  accountName,
  currentBalance,
  invertBalance = false,
  reconstructBalance = false,
  balanceHistory = null,
  fromDate,
  summaryAccountType,
  keepBaseline = false,
  progressDialog,
}: ExecuteBalanceUploadParams): Promise<BalanceUploadResult> {
  const todayFormatted = getTodayLocal();
  const monarchBalance = applyBalanceSign(currentBalance, invertBalance);
  // Read the baseline BEFORE this upload overwrites it with today's balance.
  const previous = readStoredBalanceBaseline(accountService.getAccountData(integrationId, sourceAccountId));
  const reportBalanceChange = (): BalanceChangeData => {
    const balanceChange = buildBalanceChange({
      previous,
      newBalance: monarchBalance as number,
      accountType: summaryAccountType,
    });
    progressDialog?.updateBalanceChange(sourceAccountId, balanceChange);
    return balanceChange;
  };

  if (currentBalance === null || currentBalance === undefined) {
    if (progressDialog) {
      progressDialog.updateStepStatus(sourceAccountId, 'balance', 'skipped', 'Not available');
    }
    return { success: true, message: 'Not available', monarchBalance: null };
  }

  if (invertBalance) {
    debugLog(`[${integrationId}] Inverting balance (invertBalance setting enabled)`);
  }

  // Balance history upload (first sync with reconstruction, or subsequent sync with hook)
  if (reconstructBalance && balanceHistory && balanceHistory.length > 0) {
    if (progressDialog) {
      progressDialog.updateStepStatus(sourceAccountId, 'balance', 'processing', 'Uploading...');
    }

    const success = await uploadBalanceHistory({
      monarchAccountId,
      balanceHistory,
      accountName,
      fromDate: fromDate || balanceHistory[0].date,
      toDate: todayFormatted,
    });

    if (success) {
      // Persist current balance for next sync's diff display
      accountService.updateAccountInList(integrationId, sourceAccountId, {
        lastSyncBalance: monarchBalance,
        lastSyncBalanceDate: todayFormatted,
      });

      // Compute actual calendar day span (data points only cover transaction/statement dates)
      const firstDate = balanceHistory[0].date;
      const lastDate = balanceHistory[balanceHistory.length - 1].date;
      const daySpan = Math.round((new Date(lastDate).getTime() - new Date(firstDate).getTime()) / 86400000) + 1;
      const dayLabel = `${daySpan} days`;

      if (progressDialog) {
        progressDialog.updateStepStatus(sourceAccountId, 'balance', 'success', dayLabel);
      }
      return {
        success: true,
        message: dayLabel,
        monarchBalance,
        balanceChange: reportBalanceChange(),
      };
    }

    if (progressDialog) {
      progressDialog.updateStepStatus(sourceAccountId, 'balance', 'error', 'Upload failed');
    }
    return { success: false, message: 'Upload failed', monarchBalance };
  }

  // Empty balance history when reconstruction was requested but no data available
  if (reconstructBalance && (!balanceHistory || balanceHistory.length === 0)) {
    if (progressDialog) {
      progressDialog.updateStepStatus(sourceAccountId, 'balance', 'skipped', 'No history data');
    }
    return { success: true, message: 'No history data', monarchBalance };
  }

  // Regular single-day balance upload
  const success = await uploadSingleDayBalance({
    monarchAccountId,
    balance: monarchBalance,
    accountName,
    date: todayFormatted,
  });

  if (success) {
    const formatted = `$${Math.abs(currentBalance).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
    if (!keepBaseline) {
      // Persist current balance for next sync's diff display
      accountService.updateAccountInList(integrationId, sourceAccountId, {
        lastSyncBalance: monarchBalance,
        lastSyncBalanceDate: todayFormatted,
      });
    }
    if (progressDialog) {
      progressDialog.updateStepStatus(sourceAccountId, 'balance', 'success', formatted);
    }
    return {
      success: true,
      message: formatted,
      monarchBalance,
      balanceChange: reportBalanceChange(),
    };
  }

  if (progressDialog) {
    progressDialog.updateStepStatus(sourceAccountId, 'balance', 'error', 'Upload failed');
  }
  return { success: false, message: 'Upload failed', monarchBalance };
}

export default {
  generateBalanceCSV,
  generateBalanceHistoryCSV,
  applyBalanceSign,
  uploadSingleDayBalance,
  uploadBalanceHistory,
  executeBalanceUploadStep,
};
