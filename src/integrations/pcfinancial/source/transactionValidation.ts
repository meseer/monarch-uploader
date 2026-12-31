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
import type { PcFinancialPendingTransaction, PcFinancialTransaction } from './types';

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
 * PC Financial's own time zone. Every timestamp it reports with an offset uses
 * Eastern time, and a freshly posted transaction carries only a date, written
 * as Eastern midnight.
 */
const SOURCE_TIME_ZONE = 'America/Toronto';

/** A timestamp at exactly midnight with an explicit offset: a date, not a time. */
const DATE_ONLY_TIMESTAMP_PATTERN = /^(\d{4}-\d{2}-\d{2})T00:00:00(\.0+)?[+-]\d{2}:?\d{2}$/;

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
    const label = [tx.merchantName, tx.description].find((v) => typeof v === 'string' && v.trim()) as
      | string
      | undefined;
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
 * PC Financial reports `authorizedTimestamp` as `…-05:00` for pending and
 * freshly posted transactions and as `…Z` for settled ones, so all are
 * normalized before they are compared or hashed.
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
 * Get the calendar date of a UTC timestamp in PC Financial's time zone
 * (Eastern).
 *
 * A purchase goes through three forms, each with a differently written time:
 * pending (`18:30:00-05:00`), freshly posted (`00:00:00-05:00`, a date only)
 * and settled (`23:30:00Z`). The Eastern date is the same in all three; the
 * UTC date is not for purchases made after 7 pm Eastern.
 *
 * @param utcTimestamp - Timestamp as a UTC ISO string
 * @returns Date as `YYYY-MM-DD`
 */
export function toSourceDate(utcTimestamp: string): string {
  // The en-CA locale formats dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: SOURCE_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(utcTimestamp));
}

/**
 * Check whether a timestamp carries only a date (Eastern midnight), as
 * freshly posted transactions do.
 *
 * @param value - Raw timestamp
 * @returns True for a date-only timestamp
 */
export function isDateOnlyTimestamp(value: unknown): boolean {
  return typeof value === 'string' && DATE_ONLY_TIMESTAMP_PATTERN.test(value.trim());
}

/**
 * Check whether a posted transaction has not been settled yet.
 *
 * PC Financial posts a purchase in two steps. A freshly posted record has no
 * `pcbTransactionNumber` (the ID deduplication relies on), no
 * `settlementDate`, type `UNCATEGORIZED` and a date-only timestamp; a day or
 * so later it gains the number and the real authorization time. Until then the
 * record still carries its `authorizationCode`, so it is handled like a
 * pending transaction rather than rejected.
 *
 * @param raw - Transaction from the posted-transactions response
 * @returns True when the record has an authorization code but no transaction number
 */
export function isAwaitingSettlement(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const tx = raw as Record<string, unknown>;
  return extractTransactionId(tx.pcbTransactionNumber) === null && extractTransactionId(tx.authorizationCode) !== null;
}

/**
 * Validate one pending transaction and normalize it to the shape the sync
 * relies on. Used for authorizations from `/authorized-transactions` and for
 * posted records that are not settled yet (see {@link isAwaitingSettlement}).
 *
 * Pending transactions have no `pcbTransactionNumber`; they are matched to
 * their settled version by `authorizationCode` and the Eastern date of
 * `authorizedTimestamp` (see `getPendingIdFields` in the sync hooks), which
 * every form carries. `postedDate` is set to that date so date filtering and
 * invalid-transaction reporting work as they do for posted transactions. A
 * date-only timestamp is not kept as `transactionTimestamp`, so the upload
 * date is that date rather than Eastern midnight converted to local time.
 *
 * @param raw - Transaction from the authorized-transactions response, or an unsettled posted one
 * @param accountId - Session account ID the transactions were requested for
 * @returns The normalized transaction, an invalid-transaction report, or a skip
 */
export function validatePendingTransaction(raw: unknown, accountId: string): PendingValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { invalid: { reasons: ['Unreadable pending transaction record'] } };
  }

  const tx = raw as Record<string, unknown>;
  const status =
    typeof tx.authorizedTransactionStatus === 'string' ? tx.authorizedTransactionStatus.trim().toUpperCase() : '';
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

  const postedDate = authorizedTimestamp ? toSourceDate(authorizedTimestamp) : null;
  const dateOnly = isDateOnlyTimestamp(tx.authorizedTimestamp);
  const merchantName = typeof tx.merchantName === 'string' && tx.merchantName.trim() ? tx.merchantName.trim() : null;
  if (reasons.length > 0) {
    const label = [tx.merchantName, tx.description].find((v) => typeof v === 'string' && v.trim()) as
      | string
      | undefined;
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
      transactionTimestamp: dateOnly ? undefined : (authorizedTimestamp as string),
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

/**
 * Shift a `YYYY-MM-DD` date by whole days.
 *
 * @param date - Date to shift
 * @param days - Days to add (negative to subtract)
 * @returns Shifted date
 */
export function shiftDate(date: string, days: number): string {
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}
