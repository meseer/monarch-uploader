import { debugLog } from '../../../../core/utils';
import { applyMerchantMapping } from '../../../../mappers/merchant';
import type { SyncCallbacks, SyncHooks } from '../../../types';
import { resolvePcFinancialCategories, type CategorizableTransaction } from './categories';
import { extractUtcTimestamp } from '../../source/transactionValidation';
import type {
  PcFinancialAccount, PcFinancialApiClient, PcFinancialPendingTransaction, PcFinancialTransaction,
} from '../../source/api';

export interface ProcessedPcFinancialTransaction extends Record<string, unknown> {
  date: string;
  merchant: string;
  originalStatement: string;
  amount: number;
  referenceNumber: string;
  isPending: boolean;
  /** `pcf-tx:{hash}` for pending transactions; written to Monarch notes for reconciliation */
  pendingId: string | null;
  autoCategory: null;
  /** `pcf-tx:{hash}` from pending/settled matching; becomes Monarch's `Id` column */
  txHashId?: string;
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
 * Get the stable values that identify one card authorization, for the pending
 * transaction hash.
 *
 * PC Financial gives pending transactions no `pcbTransactionNumber`, and the
 * `transactionId` of a posted one changes on every request. What the pending
 * (`/authorized-transactions`) and posted (`/posted-transactions`) versions of
 * one purchase share is the authorization: `authorizationCode` and
 * `authorizedTimestamp`. The timestamp is reduced to its UTC date because the
 * two feeds format it differently (`-05:00` vs `Z`), and the amount is left
 * out because it can change at settlement (tips, fuel pre-authorizations).
 * `debitCredit` separates a purchase from a refund authorized the same day.
 *
 * Posted transactions without an authorization code (payments, interest,
 * fees) never had a pending version; they hash by their own stable
 * `pcbTransactionNumber` so they cannot collide with anything.
 *
 * The inputs are frozen once released: the hash is written into Monarch notes
 * (see `buildHashMaps` in `services/common/pendingReconciliation`).
 *
 * @param tx - Validated pending or posted transaction
 * @returns Field values to hash
 */
export function getPendingIdFields(tx: Record<string, unknown>): string[] {
  const authorizationCode = typeof tx.authorizationCode === 'string' ? tx.authorizationCode.trim() : '';
  const authorizedAt = extractUtcTimestamp(tx.authorizedTimestamp);
  if (authorizationCode && authorizedAt) {
    return ['auth', authorizationCode, authorizedAt.slice(0, 10), String(tx.debitCredit ?? '')];
  }
  return ['posted', String(tx.transactionId ?? '')];
}

/**
 * Convert a PC Financial transaction to the shared sync shape.
 *
 * @param tx - Validated posted transaction from PC Financial
 * @param timeZone - Optional IANA time zone for the transaction date (defaults to local)
 * @param pendingId - Generated `pcf-tx:{hash}` ID when the transaction is pending
 * @returns Normalized transaction for Monarch upload
 */
export function processTransaction(
  tx: PcFinancialTransaction,
  timeZone?: string,
  pendingId: string | null = null,
): ProcessedPcFinancialTransaction {
  const date = getLocalTransactionDate(tx, timeZone);
  const sourceName = tx.merchantName || tx.description;
  const rawMerchant = sourceName || 'Unknown merchant';
  return {
    date,
    merchant: (sourceName && applyMerchantMapping(sourceName.replace(/\s+/g, ' '))) || rawMerchant,
    originalStatement: tx.description || rawMerchant,
    amount: toMonarchAmount(tx),
    referenceNumber: pendingId ?? tx.transactionId,
    isPending: pendingId !== null,
    pendingId,
    autoCategory: null,
    bankCategoryCode: nonEmpty(tx.merchantCategoryGroupCode),
    bankCategoryLabel: nonEmpty(tx.merchantCategoryGroupLabel),
    ...(typeof tx.txHashId === 'string' ? { txHashId: tx.txHashId } : {}),
  };
}

const syncHooks: SyncHooks = {
  async fetchTransactions(api: unknown, accountId: string, fromDate: string, { onProgress }: SyncCallbacks) {
    const client = api as PcFinancialApiClient;
    onProgress('Fetching posted transactions...');
    const posted = await client.getPostedTransactions(accountId, fromDate);
    onProgress('Fetching pending transactions...');
    const pending = await client.getPendingTransactions(accountId);
    return {
      settled: posted.transactions,
      pending: pending.transactions,
      metadata: {},
      invalid: [...posted.invalid, ...pending.invalid],
    };
  },
  processTransactions(settled: unknown[], pending: unknown[], { includePending }: { includePending: boolean }) {
    const pendingWithIds = pending as Array<PcFinancialPendingTransaction & { generatedId?: string }>;
    return {
      settled: (settled as PcFinancialTransaction[]).map((tx) => processTransaction(tx)),
      pending: includePending
        ? pendingWithIds
          .filter((tx) => Boolean(tx.generatedId))
          .map((tx) => processTransaction(tx, undefined, tx.generatedId as string))
        : [],
    };
  },
  getSettledRefId(tx: Record<string, unknown>) {
    return tx.referenceNumber as string;
  },
  getPendingRefId(tx: Record<string, unknown>) {
    return (tx.pendingId as string) || '';
  },
  getPendingIdFields,
  getSettledAmount(tx: Record<string, unknown>) {
    return toMonarchAmount(tx as unknown as PcFinancialTransaction);
  },
  async resolveCategories(transactions: unknown[], accountId?: string) {
    return resolvePcFinancialCategories(transactions as CategorizableTransaction[], accountId ?? '');
  },
  buildTransactionNotes(
    tx: Record<string, unknown>,
    { storeTransactionDetailsInNotes = false }: { storeTransactionDetailsInNotes?: boolean } = {},
  ) {
    // Pending rows always carry their pcf-tx ID: reconciliation finds them by it.
    if (tx.isPending) return tx.pendingId ? String(tx.pendingId) : '';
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
