/**
 * PC Financial posted-transaction validation.
 *
 * Each transaction is checked on its own. A transaction that fails is reported
 * as an {@link InvalidSourceTransaction} instead of failing the whole sync; the
 * orchestrator skips it, shows the reasons, and retries it on the next sync.
 *
 * The checks only cover what the upload truly needs:
 * - a stable transaction number, `pcbTransactionNumber` (deduplication; the
 *   `transactionId` field changes on every request),
 * - a posted date (CSV date and fetch-window filtering),
 * - an amount and a DEBIT/CREDIT indicator (the amount's direction comes from
 *   `debitCredit`, because PC Financial's sign convention for
 *   `signedFinalAmount` is not reliable),
 * - CAD currency (the Monarch account is in CAD; a missing code is assumed CAD),
 * - the account, when the transaction names one (guards against uploading
 *   another account's transactions).
 *
 * @module integrations/pcfinancial/source/transactionValidation
 */

import type { InvalidSourceTransaction } from '../../types';
import type { PcFinancialPendingTransaction, PcFinancialTransaction } from './api';

const DATE_PREFIX_PATTERN = /^(\d{4}-\d{2}-\d{2})/;
const NUMERIC_STRING_PATTERN = /^[-+]?\d+(\.\d+)?$/;
const MAX_DISPLAY_LENGTH = 40;

export type TransactionValidationResult =
  | { transaction: PcFinancialTransaction; invalid?: undefined }
  | { transaction?: undefined; invalid: InvalidSourceTransaction };

export type PendingValidationResult =
  | { transaction: PcFinancialPendingTransaction; invalid?: undefined; skipped?: undefined }
  | { transaction?: undefined; invalid: InvalidSourceTransaction; skipped?: undefined }
  /** A declined or otherwise non-approved authorization: not money that moved, so not uploaded */
  | { transaction?: undefined; invalid?: undefined; skipped: true };

/** Authorization statuses that represent money actually held on the card. */
const APPROVED_STATUS = 'APPROVED';

/**
 * Shorten a string for display in the progress dialog.
 *
 * @param value - String to shorten
 * @returns String of at most {@link MAX_DISPLAY_LENGTH} characters
 */
function truncate(value: string): string {
  return value.length > MAX_DISPLAY_LENGTH ? `${value.slice(0, MAX_DISPLAY_LENGTH - 1)}…` : value;
}

/**
 * Describe a field value for a validation reason.
 *
 * @param value - Field value
 * @returns Short description such as `missing`, `"PAYMENT"`, or `object`
 */
function describeValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return 'missing';
  if (typeof value === 'string') return `"${truncate(value)}"`;
  if (typeof value === 'number') return String(value);
  return typeof value;
}

/**
 * Read the posted date as `YYYY-MM-DD`. Accepts a full ISO timestamp by
 * taking its date part, and rejects impossible calendar dates.
 *
 * @param value - Raw `postedDate` value
 * @returns Normalized date, or `null` when it cannot be read
 */
export function extractPostedDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = DATE_PREFIX_PATTERN.exec(value.trim());
  if (!match) return null;
  const date = new Date(`${match[1]}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(match[1]) ? match[1] : null;
}

/**
 * Read a finite amount from a number or a plain numeric string.
 *
 * @param value - Raw amount value
 * @returns Amount, or `null` when it cannot be read
 */
function extractAmount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && NUMERIC_STRING_PATTERN.test(value.trim())) return Number(value.trim());
  return null;
}

/**
 * Read a non-empty stable transaction ID from a string or a number.
 *
 * PC Financial's own `transactionId` is regenerated on every request, so it
 * cannot be used for deduplication. `pcbTransactionNumber` is identical across
 * requests, so it is the ID the sync relies on.
 *
 * @param value - Raw `pcbTransactionNumber` value
 * @returns Stable transaction ID, or `null` when missing
 */
function extractTransactionId(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/**
 * Read the DEBIT/CREDIT indicator, ignoring case and surrounding spaces.
 *
 * @param value - Raw `debitCredit` value
 * @returns `DEBIT`, `CREDIT`, or `null` when unrecognized
 */
function extractDebitCredit(value: unknown): 'DEBIT' | 'CREDIT' | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return normalized === 'DEBIT' || normalized === 'CREDIT' ? normalized : null;
}

/**
 * Check whether the currency is CAD. A missing code is treated as CAD, since
 * PC Financial accounts are CAD-denominated.
 *
 * @param value - Raw `currencyCode` value
 * @returns True when the currency is CAD or not given
 */
function isCadCurrency(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  return typeof value === 'string' && value.trim().toUpperCase() === 'CAD';
}

/**
 * Validate one posted transaction and normalize the fields the sync relies on.
 *
 * @param raw - Transaction from the posted-transactions response
 * @param accountId - Session account ID the transactions were requested for
 * @returns The normalized transaction, or an invalid-transaction report
 */
export function validateTransaction(raw: unknown, accountId: string): TransactionValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { invalid: { reasons: ['Unreadable transaction record'] } };
  }

  const tx = raw as Record<string, unknown>;
  const transactionId = extractTransactionId(tx.pcbTransactionNumber);
  const postedDate = extractPostedDate(tx.postedDate);
  const amount = extractAmount(tx.signedFinalAmount);
  const debitCredit = extractDebitCredit(tx.debitCredit);
  const reasons: string[] = [];

  if (tx.accountId !== undefined && tx.accountId !== null && tx.accountId !== accountId) {
    reasons.push('Belongs to a different account');
  }
  if (!transactionId) reasons.push('Missing stable transaction number (needed to prevent duplicates)');
  if (!postedDate) reasons.push(`Unreadable posted date (${describeValue(tx.postedDate)})`);
  if (amount === null) reasons.push(`Unreadable amount (${describeValue(tx.signedFinalAmount)})`);
  if (!debitCredit) reasons.push(`Unknown debit/credit indicator (${describeValue(tx.debitCredit)})`);
  if (!isCadCurrency(tx.currencyCode)) reasons.push(`Currency is ${describeValue(tx.currencyCode)}, not CAD`);

  if (reasons.length > 0) {
    const label = [tx.merchantName, tx.description].find((v) => typeof v === 'string' && v.trim()) as string | undefined;
    return {
      invalid: {
        ...(transactionId ? { id: transactionId } : {}),
        ...(postedDate ? { date: postedDate } : {}),
        ...(label ? { description: truncate(label.trim()) } : {}),
        ...(amount !== null ? { amount } : {}),
        reasons,
      },
    };
  }

  return {
    transaction: {
      ...tx,
      accountId,
      // Replaces the per-request `transactionId` with the stable number.
      transactionId: transactionId as string,
      postedDate: postedDate as string,
      signedFinalAmount: amount as number,
      debitCredit: debitCredit as 'DEBIT' | 'CREDIT',
      currencyCode: 'CAD',
    } as PcFinancialTransaction,
  };
}

/**
 * Read an ISO timestamp with a time zone (`Z` or `±hh:mm`) and return it in UTC.
 *
 * PC Financial reports `authorizedTimestamp` as `…-05:00` for pending
 * authorizations and as `…Z` for posted transactions, so both are normalized
 * before they are compared or hashed.
 *
 * @param value - Raw timestamp
 * @returns Timestamp as a UTC ISO string, or `null` when it cannot be read
 */
export function extractUtcTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(value.trim())) return null;
  const date = new Date(value.trim());
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Validate one pending (authorized) transaction and normalize it to the shape
 * the sync relies on.
 *
 * Pending transactions have no `pcbTransactionNumber`; they are matched to
 * their posted version by `authorizationCode` and `authorizedTimestamp`
 * (see `getPendingIdFields` in the sync hooks), which both feeds carry.
 * `postedDate` is set to the UTC date of the authorization so date filtering
 * and invalid-transaction reporting work as they do for posted transactions.
 *
 * @param raw - Transaction from the authorized-transactions response
 * @param accountId - Session account ID the transactions were requested for
 * @returns The normalized transaction, an invalid-transaction report, or a skip
 */
export function validatePendingTransaction(raw: unknown, accountId: string): PendingValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { invalid: { reasons: ['Unreadable pending transaction record'] } };
  }

  const tx = raw as Record<string, unknown>;
  const status = typeof tx.authorizedTransactionStatus === 'string'
    ? tx.authorizedTransactionStatus.trim().toUpperCase()
    : '';
  if (status && status !== APPROVED_STATUS) return { skipped: true };

  const authorizationCode = extractTransactionId(tx.authorizationCode);
  const authorizedTimestamp = extractUtcTimestamp(tx.authorizedTimestamp);
  const amount = extractAmount(tx.signedFinalAmount);
  const debitCredit = extractDebitCredit(tx.debitCredit);
  const reasons: string[] = [];

  if (tx.accountId !== undefined && tx.accountId !== null && tx.accountId !== accountId) {
    reasons.push('Belongs to a different account');
  }
  if (!authorizationCode) reasons.push('Missing authorization code (needed to match the posted transaction)');
  if (!authorizedTimestamp) reasons.push(`Unreadable authorization time (${describeValue(tx.authorizedTimestamp)})`);
  if (amount === null) reasons.push(`Unreadable amount (${describeValue(tx.signedFinalAmount)})`);
  if (!debitCredit) reasons.push(`Unknown debit/credit indicator (${describeValue(tx.debitCredit)})`);
  if (!isCadCurrency(tx.currencyCode)) reasons.push(`Currency is ${describeValue(tx.currencyCode)}, not CAD`);

  const postedDate = authorizedTimestamp ? authorizedTimestamp.slice(0, 10) : null;
  const merchantName = typeof tx.merchantName === 'string' && tx.merchantName.trim() ? tx.merchantName.trim() : null;
  if (reasons.length > 0) {
    const label = [tx.merchantName, tx.description].find((v) => typeof v === 'string' && v.trim()) as string | undefined;
    return {
      invalid: {
        ...(authorizationCode ? { id: authorizationCode } : {}),
        ...(postedDate ? { date: postedDate } : {}),
        ...(label ? { description: truncate(label.trim()) } : {}),
        ...(amount !== null ? { amount } : {}),
        reasons,
      },
    };
  }

  return {
    transaction: {
      ...tx,
      accountId,
      transactionId: authorizationCode as string,
      authorizationCode: authorizationCode as string,
      authorizedTimestamp: authorizedTimestamp as string,
      transactionTimestamp: authorizedTimestamp as string,
      postedDate: postedDate as string,
      signedFinalAmount: amount as number,
      debitCredit: debitCredit as 'DEBIT' | 'CREDIT',
      currencyCode: 'CAD',
      // The authorization's own description names the request type ("Token
      // Auth Request"), not the purchase, so the merchant stands in for it.
      ...(merchantName ? { description: merchantName, authorizationDescription: tx.description } : {}),
      isPending: true,
    } as PcFinancialPendingTransaction,
  };
}
