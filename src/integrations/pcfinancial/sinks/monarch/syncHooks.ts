import { debugLog } from '../../../../core/utils';
import { applyMerchantMapping } from '../../../../mappers/merchant';
import type { SyncCallbacks, SyncHooks } from '../../../types';
import { resolvePcFinancialCategories, type CategorizableTransaction } from './categories';
import type { PcFinancialAccount, PcFinancialApiClient, PcFinancialTransaction } from '../../source/api';

export interface ProcessedPcFinancialTransaction extends Record<string, unknown> {
  date: string;
  merchant: string;
  originalStatement: string;
  amount: number;
  referenceNumber: string;
  isPending: false;
  pendingId: null;
  autoCategory: null;
  /** `merchantCategoryGroupCode`: the category mapping key */
  bankCategoryCode: string | null;
  /** `merchantCategoryGroupLabel`: shown to the user */
  bankCategoryLabel: string | null;
}

/**
 * Convert a PC Financial amount to Monarch's sign convention (negative =
 * money out). The direction comes from `debitCredit`, not from the sign of
 * `signedFinalAmount`: PC Financial reports credit card purchases as DEBIT
 * with a positive `signedFinalAmount`.
 *
 * @param tx - Validated posted transaction
 * @returns Negative amount for DEBIT, positive amount for CREDIT
 */
export function toMonarchAmount(tx: Pick<PcFinancialTransaction, 'debitCredit' | 'signedFinalAmount'>): number {
  const magnitude = Math.abs(tx.signedFinalAmount);
  return tx.debitCredit === 'DEBIT' ? -magnitude : magnitude;
}

/**
 * Get the date a transaction happened on, in the user's local time zone.
 * `transactionTimestamp` is UTC, so taking its date part directly would put
 * evening purchases on the next day. Falls back to `postedDate` when the
 * timestamp is missing or unreadable.
 *
 * @param tx - Validated posted transaction
 * @param timeZone - IANA time zone to convert to; defaults to the browser's local zone
 * @returns Date as `YYYY-MM-DD`
 */
export function getLocalTransactionDate(
  tx: Pick<PcFinancialTransaction, 'postedDate' | 'transactionTimestamp'>,
  timeZone?: string,
): string {
  const parsed = typeof tx.transactionTimestamp === 'string' ? new Date(tx.transactionTimestamp) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) return tx.postedDate;
  // The en-CA locale formats dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(parsed);
}

/** Return a trimmed non-empty string, or null. */
function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Convert a posted PC Financial transaction to the shared sync shape.
 *
 * @param tx - Validated posted transaction from PC Financial
 * @param timeZone - Optional IANA time zone for the transaction date (defaults to local)
 * @returns Normalized transaction for Monarch upload
 */
export function processTransaction(tx: PcFinancialTransaction, timeZone?: string): ProcessedPcFinancialTransaction {
  const date = getLocalTransactionDate(tx, timeZone);
  const sourceName = tx.merchantName || tx.description;
  const rawMerchant = sourceName || 'Unknown merchant';
  return {
    date,
    merchant: (sourceName && applyMerchantMapping(sourceName.replace(/\s+/g, ' '))) || rawMerchant,
    originalStatement: tx.description || rawMerchant,
    amount: toMonarchAmount(tx),
    referenceNumber: tx.transactionId,
    isPending: false,
    pendingId: null,
    autoCategory: null,
    bankCategoryCode: nonEmpty(tx.merchantCategoryGroupCode),
    bankCategoryLabel: nonEmpty(tx.merchantCategoryGroupLabel),
  };
}

const syncHooks: SyncHooks = {
  async fetchTransactions(api: unknown, accountId: string, fromDate: string, { onProgress }: SyncCallbacks) {
    onProgress('Fetching posted transactions...');
    const client = api as PcFinancialApiClient;
    const { transactions, invalid } = await client.getPostedTransactions(accountId, fromDate);
    return { settled: transactions, pending: [], metadata: {}, invalid };
  },
  processTransactions(settled: unknown[]) {
    return { settled: (settled as PcFinancialTransaction[]).map((tx) => processTransaction(tx)), pending: [] };
  },
  getSettledRefId(tx: Record<string, unknown>) {
    return tx.referenceNumber as string;
  },
  getPendingRefId() {
    return '';
  },
  async resolveCategories(transactions: unknown[], accountId?: string) {
    return resolvePcFinancialCategories(transactions as CategorizableTransaction[], accountId ?? '');
  },
  buildTransactionNotes(
    tx: Record<string, unknown>,
    { storeTransactionDetailsInNotes = false }: { storeTransactionDetailsInNotes?: boolean } = {},
  ) {
    return storeTransactionDetailsInNotes && tx.referenceNumber ? String(tx.referenceNumber) : '';
  },
  async suggestStartDate(api: unknown, accountId: string) {
    try {
      const client = api as PcFinancialApiClient;
      const dateOpened = await client.getAccountOpenedDate(accountId);
      if (dateOpened) {
        return { date: dateOpened, description: 'Account opening date' };
      }
    } catch (error) {
      debugLog('[PC Financial hooks] Could not fetch account opening date:', (error as Error).message);
    }
    return null;
  },
  buildAccountEntry(account: Record<string, unknown>) {
    const pcAccount = account as PcFinancialAccount;
    return {
      id: pcAccount.accountId,
      accountId: pcAccount.accountId,
      accountType: pcAccount.accountType,
      accountSubtype: pcAccount.accountSubtype,
      productType: pcAccount.productType,
      productCode: pcAccount.productCode,
      ...(pcAccount.maskedCardNumber ? { maskedCardNumber: pcAccount.maskedCardNumber, endingIn: pcAccount.maskedCardNumber } : {}),
      ...(pcAccount.dateOpened ? { dateOpened: pcAccount.dateOpened } : {}),
      nickname: pcAccount.displayName,
      displayName: pcAccount.displayName,
    };
  },
};

export default syncHooks;
