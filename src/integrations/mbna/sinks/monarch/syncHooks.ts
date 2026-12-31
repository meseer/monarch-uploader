/**
 * MBNA Sync Hooks
 *
 * Implementation of the SyncHooks interface for the MBNA integration.
 * These hooks provide the institution-specific logic that the generic
 * syncOrchestrator calls during the sync workflow.
 *
 * @module integrations/mbna/sinks/monarch/syncHooks
 */

import { processMbnaTransactions, resolveMbnaCategories, type ProcessedMbnaTransaction } from './transactions';
import { buildBalanceHistory, type MbnaRawTransaction } from '../../source/balanceReconstruction';
import { extractMbnaCardholder } from '../../source/cardholderExtractor';
import { formatBalanceHistoryForMonarch, type MonarchBalanceEntry } from './balanceFormatter';
import type { SyncHooks } from '../../../types';
import type { MbnaMetadata } from '../../source/types';

// ── Interfaces ──────────────────────────────────────────────

/** Parameters for buildBalanceHistory hook */
interface BuildBalanceHistoryParams {
  currentBalance: number;
  metadata: Record<string, unknown>;
  fromDate: string;
  invertBalance: boolean;
}

/** Account data passed to buildAccountEntry */
interface MbnaAccountData {
  accountId?: string;
  endingIn?: string;
  cardName?: string;
  displayName?: string;
  [key: string]: unknown;
}

// ── Hook Implementations ────────────────────────────────────

/**
 * Process raw MBNA transactions into normalized shape.
 *
 * Delegates to the existing processMbnaTransactions function which handles:
 * - Merchant sanitization via applyMerchantMapping
 * - Amount sign inversion (MBNA positive charges → negative for Monarch)
 * - Auto-categorization (e.g., PAYMENT → Credit Card Payment)
 * - Pending ID attachment from generatedId
 */
function processTransactions(
  settled: MbnaRawTransaction[],
  pending: Array<MbnaRawTransaction & { generatedId?: string }>,
  options: { includePending: boolean },
): { settled: ProcessedMbnaTransaction[]; pending: ProcessedMbnaTransaction[] } {
  const result = processMbnaTransactions(settled, pending, options);
  return {
    settled: result.settled,
    pending: result.pending,
  };
}

/**
 * Extract dedup reference ID from a settled MBNA transaction.
 */
function getSettledRefId(tx: Record<string, unknown>): string {
  return (tx.referenceNumber as string) || '';
}

/**
 * Extract dedup reference ID from a pending MBNA transaction.
 */
function getPendingRefId(tx: Record<string, unknown>): string {
  return (tx.pendingId as string) || '';
}

/**
 * Resolve Monarch categories for MBNA transactions.
 *
 * Delegates to the existing resolveMbnaCategories function which handles:
 * - Auto-categorized transactions keep their category
 * - Stored category mappings (merchant → Monarch category)
 * - High-confidence similarity auto-matching
 * - Manual prompt for unresolved merchants
 * - skipCategorization per-account setting
 */
async function resolveCategories(
  transactions: ProcessedMbnaTransaction[],
  accountId: string,
): Promise<ProcessedMbnaTransaction[]> {
  return resolveMbnaCategories(transactions, accountId);
}

/**
 * Build notes string for an MBNA transaction CSV row.
 *
 * For settled transactions: includes referenceNumber if storeTransactionDetailsInNotes is enabled.
 * For pending transactions: always includes the generated pendingId for reconciliation.
 */
function buildTransactionNotes(
  tx: Record<string, unknown>,
  { storeTransactionDetailsInNotes = false }: { storeTransactionDetailsInNotes: boolean } = {
    storeTransactionDetailsInNotes: false,
  },
): string {
  const notesParts: string[] = [];

  // Include reference number if setting is enabled (for settled transactions)
  if (storeTransactionDetailsInNotes && !tx.isPending && tx.referenceNumber) {
    notesParts.push(tx.referenceNumber as string);
  }

  // For pending transactions, always include the generated hash ID for reconciliation
  if (tx.isPending && tx.pendingId) {
    notesParts.push(tx.pendingId as string);
  }

  return notesParts.join('\n');
}

/**
 * Get stable field values for pending transaction ID hashing.
 *
 * Fields used:
 * - transactionDate: Transaction date (YYYY-MM-DD)
 * - description: Sanitized merchant name (asterisk suffix stripped)
 * - amount: Transaction amount
 * - endingIn: Card last 4 digits
 */
function getPendingIdFields(tx: Record<string, unknown>): string[] {
  // Strip asterisk suffix from description for consistent hashing
  // "Amazon.ca*RA6HH70U3 TORONTO ON" → "Amazon.ca"
  let sanitizedDescription = ((tx.description as string) || '').trim();
  const asteriskIndex = sanitizedDescription.indexOf('*');
  if (asteriskIndex > 0) {
    sanitizedDescription = sanitizedDescription.substring(0, asteriskIndex).trim();
  }

  return [
    (tx.transactionDate as string) || '',
    sanitizedDescription,
    tx.amount !== undefined && tx.amount !== null ? String(tx.amount) : '',
    (tx.endingIn as string) || '',
  ];
}

/**
 * Get the Monarch-normalized settled amount for a raw MBNA transaction.
 *
 * MBNA amounts: positive = charge, negative = payment
 * Monarch expects: negative = charge, positive = payment
 * So we negate.
 */
function getSettledAmount(settledTx: Record<string, unknown>): number {
  const rawAmount = parseFloat(String(settledTx.amount)) || 0;
  return -rawAmount;
}

/**
 * Build balance history for first-sync reconstruction.
 *
 * Uses the MBNA balance reconstruction module to compute daily balances
 * from statement data, then formats for Monarch (negates by default
 * for credit card liability convention; skips negation if invertBalance is on).
 */
function buildBalanceHistoryHook({
  currentBalance,
  metadata,
  fromDate,
  invertBalance,
}: BuildBalanceHistoryParams): MonarchBalanceEntry[] | null {
  const typedMetadata = metadata as unknown as MbnaMetadata;
  const rawHistory = buildBalanceHistory({
    currentBalance,
    statements: typedMetadata.statements,
    currentCycleSettled: typedMetadata.currentCycle?.settled || [],
    startDate: fromDate,
  });

  if (!rawHistory || rawHistory.length === 0) return null;

  // formatBalanceHistoryForMonarch negates by default; if invertBalance is on, skip that negation
  return invertBalance
    ? rawHistory.map((e) => ({ date: e.date, amount: e.balance }))
    : formatBalanceHistoryForMonarch(rawHistory);
}

/**
 * Build the institution-specific portion of the account storage entry.
 *
 * Returns the fields stored under the manifest's `accountKeyName` ('mbnaAccount')
 * in the consolidated accounts list.
 */
function buildAccountEntry(account: Record<string, unknown>): Record<string, unknown> {
  const acct = account as unknown as MbnaAccountData;
  return {
    id: acct.accountId,
    endingIn: acct.endingIn,
    cardName: acct.cardName,
    nickname: acct.displayName || `MBNA Card (${acct.endingIn})`,
  };
}

/** MBNA sync hooks implementation */
const mbnaSyncHooks: SyncHooks = {
  // Required hooks
  processTransactions: processTransactions as unknown as SyncHooks['processTransactions'],
  getSettledRefId,
  getPendingRefId,
  resolveCategories: resolveCategories as unknown as SyncHooks['resolveCategories'],
  buildTransactionNotes,

  // Optional hooks
  getPendingIdFields,
  extractCardholder: extractMbnaCardholder,
  getSettledAmount,
  buildBalanceHistory: buildBalanceHistoryHook as SyncHooks['buildBalanceHistory'],
  buildAccountEntry,
};

export default mbnaSyncHooks;
