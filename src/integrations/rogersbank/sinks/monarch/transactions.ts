/**
 * Rogers Bank → Monarch transaction mapping
 *
 * Normalizes Rogers Bank activities for the sync orchestrator and builds the
 * Monarch-specific pieces: notes (including foreign exchange details), dedup
 * keys and the stable fields hashed into `rb-tx:` IDs.
 *
 * @module integrations/rogersbank/sinks/monarch/transactions
 */

import { debugLog } from '../../../../core/utils';
import { getForeignCurrencyTag } from '../../../../core/currency';
import { applyMerchantMapping } from '../../../../mappers/merchant';
import type { RogersRawTransaction } from '../../source/transactions';

/** A Rogers Bank activity normalized for the orchestrator and CSV */
export interface ProcessedRogersTransaction extends Record<string, unknown> {
  date: string;
  merchant: string;
  originalStatement: string;
  /** Monarch sign: charges negative, payments positive */
  amount: number;
  referenceNumber: string;
  isPending: boolean;
  pendingId: string | null;
  txHashId?: string | null;
  autoCategory: string | null;
  /** Rogers' merchant category, the key for category mappings */
  bankCategory: string;
  activityType: string;
  activityClassification: string;
  foreign: RogersRawTransaction['foreign'] | null;
  /** Extra Monarch tags: the currency code of a foreign purchase */
  tags: string[];
  resolvedMonarchCategory?: string;
  cardholderOwner?: string | null;
  cardholderTag?: string | null;
  cardholderOwnerUserId?: string | null;
}

/**
 * Merchant name length used in the hash. Rogers cuts pending descriptions to
 * about 21 characters and settled ones to about 23, so both are cut to 20.
 */
const MERCHANT_NAME_HASH_LENGTH = 20;

/** Matches the foreign amount placeholder written on pending rows */
const PENDING_FX_PLACEHOLDER = /[\d.]+ [A-Z]{3} @ pending/g;

/**
 * Category for activities Rogers classifies itself: fees, and cash advances
 * or ATM withdrawals (both classification and category `CASH`).
 */
function getAutoCategory(tx: RogersRawTransaction): string | null {
  if (tx.activityClassification === 'FEES') return 'Financial Fees';
  if (tx.activityClassification === 'CASH' && tx.activityCategory === 'CASH') return 'Cash & ATM';
  return null;
}

/** Rogers' merchant category for an activity, the key for category mappings */
export function getBankCategory(tx: RogersRawTransaction): string {
  return tx.merchant?.categoryDescription || tx.merchant?.category || 'Uncategorized';
}

/** Normalize one activity. Rogers amounts are positive for charges, so they are negated. */
function processTransaction(tx: RogersRawTransaction, isPending: boolean): ProcessedRogersTransaction {
  const merchantName = tx.merchant?.name || '';
  const currencyTag = getForeignCurrencyTag(tx.foreign?.originalAmount?.currency);
  return {
    date: tx.date || '',
    merchant: applyMerchantMapping(merchantName),
    originalStatement: merchantName,
    amount: -(Number(tx.amount?.value) || 0),
    referenceNumber: tx.referenceNumber || '',
    isPending,
    pendingId: isPending ? (tx.generatedId as string) || null : null,
    txHashId: (tx.txHashId as string | undefined) ?? null,
    autoCategory: getAutoCategory(tx),
    bankCategory: getBankCategory(tx),
    activityType: tx.activityType || '',
    activityClassification: tx.activityClassification || '',
    foreign: tx.foreign || null,
    tags: currencyTag ? [currencyTag] : [],
    // Cardholder annotations the orchestrator applied to the raw activity
    cardholderOwner: tx.cardholderOwner as string | undefined,
    cardholderTag: tx.cardholderTag as string | undefined,
    cardholderOwnerUserId: tx.cardholderOwnerUserId as string | undefined,
  };
}

/**
 * Normalize settled and pending activities for the orchestrator.
 * Pending activities are dropped when the account excludes them.
 */
export function processRogersTransactions(
  settled: RogersRawTransaction[],
  pending: RogersRawTransaction[],
  { includePending = true }: { includePending?: boolean } = {},
): { settled: ProcessedRogersTransaction[]; pending: ProcessedRogersTransaction[] } {
  const result = {
    settled: settled.map((tx) => processTransaction(tx, false)),
    pending: includePending ? pending.map((tx) => processTransaction(tx, true)) : [],
  };
  debugLog('[rogersbank] Processed transactions:', { settled: result.settled.length, pending: result.pending.length });
  return result;
}

/**
 * Dedup key of a settled activity: its reference number, or its hash when it
 * has none. A fee shares the reference number of the purchase it belongs to,
 * so fees get a `:fee` suffix.
 *
 * Works on raw activities (pending reconciliation) and processed ones (upload
 * filtering): both carry `referenceNumber`, `txHashId` and `activityClassification`.
 */
export function getSettledDedupKey(tx: Record<string, unknown>): string {
  const key = (tx.referenceNumber as string) || (tx.txHashId as string) || '';
  return key && tx.activityClassification === 'FEES' ? `${key}:fee` : key;
}

/**
 * The fields hashed into an activity's `rb-tx:` ID. They are the same for the
 * pending and settled versions of one purchase:
 * - date (pending dates are first moved to local time, see source/transactions.ts)
 * - the foreign amount and currency for a foreign purchase (the CAD amount
 *   changes with the exchange rate at settlement), otherwise the CAD amount
 * - the first 20 characters of the merchant name
 * - the merchant category code and the masked card number
 *
 * Frozen: these IDs are stored in Monarch notes and the dedup list. The
 * cardholder name must never be added.
 */
export function getPendingIdFields(tx: RogersRawTransaction): string[] {
  const hasForeignAmount = Boolean(tx.foreign?.originalAmount?.value);
  return [
    tx.date || '',
    String(hasForeignAmount ? tx.foreign?.originalAmount?.value || '' : tx.amount?.value || ''),
    hasForeignAmount ? tx.foreign?.originalAmount?.currency || '' : tx.amount?.currency || '',
    (tx.merchant?.name || '').substring(0, MERCHANT_NAME_HASH_LENGTH),
    tx.merchant?.categoryCode || '',
    tx.cardNumber || '',
  ];
}

/** Monarch amount of a settled activity: Rogers charges are positive, Monarch's negative */
export function getSettledAmount(tx: RogersRawTransaction): number {
  return -(parseFloat(String(tx.amount?.value)) || 0);
}

/**
 * Foreign exchange line for a settled activity, e.g. "99.77 USD @ 1.3622".
 * @param rate - Exchange rate to show
 */
function formatFxLines(foreign: NonNullable<RogersRawTransaction['foreign']>, rate: number): string[] {
  const lines = [
    `${foreign.originalAmount?.value} ${foreign.originalAmount?.currency || ''} @ ${rate > 0 ? rate : 'N/A'}`,
  ];
  if (foreign.exchangeFee?.value) {
    lines.push(`Exchange fee: ${foreign.exchangeFee.value} ${foreign.exchangeFee.currency || 'CAD'}`);
  }
  return lines;
}

/** The base exchange rate, which Rogers sends as a number or as `{ parsedValue }` */
function getBaseRate(foreign: NonNullable<RogersRawTransaction['foreign']>): number {
  const rate = foreign.conversionRate;
  return typeof rate === 'number' ? rate : rate?.parsedValue || 0;
}

/**
 * Notes for a transaction's CSV row:
 * - settled, when the account stores details: `{activityType} / {referenceNumber}`
 * - a foreign purchase: the foreign amount and rate (`@ pending` until it
 *   settles; settled rows prefer the rate including the markup) and any fee
 * - pending: the `rb-tx:` ID that pending reconciliation looks for
 */
export function buildTransactionNotes(
  tx: Record<string, unknown>,
  { storeTransactionDetailsInNotes = false }: { storeTransactionDetailsInNotes: boolean } = {
    storeTransactionDetailsInNotes: false,
  },
): string {
  const processed = tx as ProcessedRogersTransaction;
  const parts: string[] = [];

  if (storeTransactionDetailsInNotes && !processed.isPending) {
    const details = `${processed.activityType || ''} / ${processed.referenceNumber || ''}`.trim();
    if (details && details !== '/') parts.push(details);
  }

  const { foreign } = processed;
  if (foreign?.originalAmount?.value) {
    if (processed.isPending) {
      parts.push(`${foreign.originalAmount.value} ${foreign.originalAmount.currency || ''} @ pending`);
    } else {
      parts.push(...formatFxLines(foreign, foreign.conversionMarkupRate || getBaseRate(foreign)));
    }
  }

  if (processed.isPending && processed.pendingId) {
    parts.push(processed.pendingId);
  }

  return parts.join('\n');
}

/**
 * Notes for a Monarch row whose pending transaction has settled: the foreign
 * exchange details replace the `@ pending` placeholder, above any notes the
 * user added. Receives the notes with the `rb-tx:` ID already handled.
 */
export function buildSettledNotes(settledTx: Record<string, unknown>, notes: string): string {
  const cleaned = notes
    .replace(PENDING_FX_PLACEHOLDER, '')
    .trim()
    .replace(/\n{2,}/g, '\n')
    .replace(/^\n+|\n+$/g, '')
    .trim();

  const { foreign } = settledTx as RogersRawTransaction;
  const fxLines = foreign?.originalAmount?.value ? formatFxLines(foreign, getBaseRate(foreign)) : [];
  return [...fxLines, cleaned].filter(Boolean).join('\n');
}
