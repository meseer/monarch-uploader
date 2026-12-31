/**
 * Rows of Wealthsimple's activity feed, and what tells them apart
 *
 * @module integrations/wealthsimple/source/transactions
 */

import { formatDate } from '../../../core/utils';

export interface WealthsimpleTransaction {
  externalCanonicalId?: string | null;
  canonicalId?: string | null;
  accountId?: string | null;
  opposingAccountId?: string | null;
  occurredAt?: string | null;
  type?: string | null;
  subType?: string | null;
  status?: string | null;
  amountSign?: string | null;
  amount?: number | null;
  currency?: string | null;
  eTransferName?: string | null;
  eTransferEmail?: string | null;
  assetSymbol?: string | null;
  assetName?: string | null;
  assetQuantity?: number | null;
  strikePrice?: number | null;
  contractType?: string | null;
  expiryDate?: string | null;
  // AFT fields
  aftOriginatorName?: string | null;
  aftTransactionType?: string | null;
  aftTransactionCategory?: string | null;
  // Bill pay fields
  billPayCompanyName?: string | null;
  billPayPayeeNickname?: string | null;
  redactedExternalAccountNumber?: string | null;
  // P2P fields
  p2pHandle?: string | null;
  p2pMessage?: string | null;
  // EFT fields
  frequency?: string | null;
  // Crypto fields
  counterAssetSymbol?: string | null;
  // Investment fields
  grossDividendRate?: number | null;
  withholdingTaxAmount?: number | null;
  announcementDate?: string | null;
  recordDate?: string | null;
  payableDate?: string | null;
  institutionName?: string | null;
  rewardProgram?: string | null;
  [key: string]: unknown;
}

/**
 * Get a unique transaction ID for a Wealthsimple transaction
 * Uses the following priority:
 * 1. externalCanonicalId (most transactions have this)
 * 2. canonicalId (e.g., interest transactions)
 * 3. Generated deterministic ID based on transaction properties
 *
 * @param transaction - Raw transaction from Wealthsimple API
 * @returns Unique transaction identifier
 */
export function getTransactionId(transaction: WealthsimpleTransaction): string {
  // Prefer externalCanonicalId (most transactions)
  if (transaction.externalCanonicalId) {
    return transaction.externalCanonicalId;
  }

  // Fall back to canonicalId (e.g., interest transactions)
  if (transaction.canonicalId) {
    return transaction.canonicalId;
  }

  // Generate deterministic ID if both are null
  // Format: "{accountId}:{datetime}:{type}:{subType}:{amount}:{currency}"
  const accountId = transaction.accountId || '';
  const datetime = transaction.occurredAt || '';
  const type = transaction.type || '';
  const subType = transaction.subType || '';
  const amount = transaction.amount !== null && transaction.amount !== undefined ? String(transaction.amount) : '';
  const currency = transaction.currency || '';

  return `generated:${accountId}:${datetime}:${type}:${subType}:${amount}:${currency}`;
}

/**
 * Check if a transaction is a prepaid (debit) card purchase on a CASH account.
 *
 * Wealthsimple reports these in two shapes:
 * - `SPEND` / `PREPAID` — the original prepaid card
 * - `PREPAID_CARD` / `PURCHASE` — the newer prepaid card
 *
 * Both carry `spendMerchant` and use the `status` field (`authorized` /
 * `settled`) like credit card transactions, rather than `unifiedStatus`.
 *
 * @param transaction - Raw transaction from Wealthsimple API
 * @returns True for either prepaid card purchase shape
 */
export function isPrepaidCardSpend(transaction: { type?: unknown; subType?: unknown }): boolean {
  const { type, subType } = transaction;
  return (type === 'SPEND' && subType === 'PREPAID') || (type === 'PREPAID_CARD' && subType === 'PURCHASE');
}

/**
 * Convert ISO timestamp to local date in YYYY-MM-DD format
 */
export function convertToLocalDate(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) return '';

  const date = new Date(isoTimestamp);
  return formatDate(date);
}
