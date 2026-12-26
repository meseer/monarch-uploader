/**
 * Normalization of Webull Canada accounts.
 *
 * Webull Canada returns all possible account slots (`CASH`, `MARGIN`, `RRSP`,
 * `TFSA`) in `tradetab/display`. Only open accounts (`status === 'audit_success'`
 * with a non-empty `secAccountId` and `accountNumber`) are included.
 *
 * @module integrations/webull/source/accounts
 */

import type { WebullAccount, WebullRawAccount, WebullTradeTabResponse } from './types';

const SUBTYPE_MAP: Record<string, string> = {
  TFSA: 'tfsa',
  RRSP: 'rrsp',
  RESP: 'resp',
  FHSA: 'brokerage',
  MARGIN: 'brokerage',
  CASH: 'brokerage',
};

const LABEL_MAP: Record<string, string> = {
  TFSA: 'TFSA',
  RRSP: 'RRSP',
  RESP: 'RESP',
  FHSA: 'FHSA',
  MARGIN: 'Margin',
  CASH: 'Cash',
};

/**
 * Map a Webull `customerType` to a Monarch investment account subtype.
 *
 * @param customerType - Webull customerType, e.g. `CASH`, `TFSA`, `RRSP`
 * @returns Monarch subtype
 */
export function monarchSubtypeFor(customerType: string): string {
  const key = String(customerType || '')
    .trim()
    .toUpperCase();
  return SUBTYPE_MAP[key] || 'brokerage';
}

/**
 * Build a readable display name for a Webull Canada account.
 *
 * @param customerType - Webull customerType
 * @param accountNumber - Account number
 * @returns Display name, e.g. "Webull Cash (1234)"
 */
export function buildDisplayName(customerType: string, accountNumber: string): string {
  const key = String(customerType || '')
    .trim()
    .toUpperCase();
  const label = LABEL_MAP[key] || key || 'Brokerage';
  const suffix = accountNumber.length >= 4 ? ` (${accountNumber.slice(-4)})` : '';
  return `Webull ${label}${suffix}`;
}

/**
 * Normalize open accounts from `/api/trading/v1/global/tradetab/display`.
 *
 * @param raw - Parsed response body
 * @returns Normalized open accounts
 */
export function normalizeAccounts(raw: unknown): WebullAccount[] {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Webull Canada returned an unexpected account response.');
  }
  const { accountList } = raw as WebullTradeTabResponse;
  if (!Array.isArray(accountList)) {
    return [];
  }

  return accountList
    .filter(
      (entry: WebullRawAccount) =>
        entry &&
        entry.status === 'audit_success' &&
        entry.secAccountId !== undefined &&
        entry.secAccountId !== null &&
        String(entry.secAccountId).trim().length > 0 &&
        typeof entry.accountNumber === 'string' &&
        entry.accountNumber.trim().length > 0,
    )
    .map((entry: WebullRawAccount) => {
      const accountId = String(entry.accountNumber).trim();
      const secAccountId = String(entry.secAccountId).trim();
      const customerType = String(entry.customerType || entry.accountType || 'CASH')
        .trim()
        .toUpperCase();
      const accountType = String(entry.accountType || customerType)
        .trim()
        .toUpperCase();
      return {
        accountId,
        secAccountId,
        customerType,
        accountType,
        status: String(entry.status || ''),
        displayName: buildDisplayName(customerType, accountId),
        currency: 'CAD' as const,
      };
    });
}
