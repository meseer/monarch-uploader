/**
 * Balance change summary
 *
 * Builds the data the progress dialog shows as "$old (date) → $new (+$change / +%)".
 * Every integration follows one rule: the baseline is a balance captured BEFORE
 * this sync writes anything, dated with the day that balance belongs to. Reading
 * the baseline after the new balance has been saved compares a balance with
 * itself and always reports no change.
 *
 * @module utils/balanceChange
 */

/** How the progress dialog summarizes an account's balance in its collapsed row. */
export type BalanceSummaryType = 'investment' | 'credit' | 'cash';

/** A balance and the day it belongs to. */
export interface BalanceBaseline {
  date: string;
  amount: number;
}

/** Data consumed by progressDialog.updateBalanceChange(). */
export interface BalanceChangeData {
  oldBalance?: number;
  newBalance: number;
  lastUploadDate?: string;
  changePercent?: number;
  accountType?: BalanceSummaryType;
  transactionCount?: number;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Read a stored baseline from an account's `lastSyncBalance` and
 * `lastSyncBalanceDate` fields. Both are written together after a successful
 * balance upload; data from a version that did not store the date has no
 * baseline, rather than one dated with an unrelated field.
 *
 * @param accountData - Consolidated account entry
 * @returns The baseline, or null when either field is missing or malformed
 */
export function readStoredBalanceBaseline(
  accountData: Record<string, unknown> | null | undefined,
): BalanceBaseline | null {
  const amount = accountData?.lastSyncBalance;
  const date = accountData?.lastSyncBalanceDate;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  if (typeof date !== 'string' || !ISO_DATE.test(date)) return null;
  return { date, amount };
}

/**
 * Build balance change data from a baseline and the new balance.
 *
 * @param params.previous - Baseline captured before this sync, or null on a first sync
 * @param params.newBalance - The balance this sync uploaded
 * @param params.accountType - How the collapsed row summarizes the account
 * @param params.transactionCount - Transactions uploaded by this sync, if it uploads any
 * @returns Data for progressDialog.updateBalanceChange()
 */
export function buildBalanceChange({
  previous, newBalance, accountType, transactionCount,
}: {
  previous: BalanceBaseline | null;
  newBalance: number;
  accountType?: BalanceSummaryType;
  transactionCount?: number;
}): BalanceChangeData {
  const data: BalanceChangeData = { newBalance };
  if (accountType) data.accountType = accountType;
  if (transactionCount !== undefined) data.transactionCount = transactionCount;
  if (!previous) return data;

  data.oldBalance = previous.amount;
  data.lastUploadDate = previous.date;
  data.changePercent = previous.amount !== 0
    ? ((newBalance - previous.amount) / Math.abs(previous.amount)) * 100
    : 0;
  return data;
}

/**
 * Map a Monarch account type (as used in manifest account-creation defaults)
 * to the progress dialog's summary type.
 *
 * @param monarchType - Monarch account type, e.g. 'brokerage', 'credit', 'depository'
 * @returns The summary type; anything unrecognized is summarized as cash
 */
export function summaryTypeForMonarchType(monarchType: string | null | undefined): BalanceSummaryType {
  if (monarchType === 'brokerage') return 'investment';
  if (monarchType === 'credit' || monarchType === 'loan') return 'credit';
  return 'cash';
}
