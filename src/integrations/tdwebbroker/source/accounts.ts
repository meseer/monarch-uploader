/**
 * Normalization of TD WebBroker accounts.
 *
 * Every account number has one entry per currency side (CAD, USD), each with
 * its own printed number (group number + a currency suffix letter). The
 * printed number is the stable key; the opaque `id` the API takes is held in
 * memory only.
 *
 * @module integrations/tdwebbroker/source/accounts
 */

import type { TdAccount, TdRawAccount } from './types';

/** Monarch subtype for an account type code; unknown types are plain brokerage. */
const SUBTYPE_RULES: Array<[RegExp, string]> = [
  [/RESP/, 'resp'],
  [/TFSA/, 'tfsa'],
  [/R?RSP/, 'rrsp'],
];

/** Readable labels for the type codes seen on WebBroker (used when there is no nickname). */
const TYPE_LABELS: Array<[RegExp, string]> = [
  [/RESP/, 'RESP'],
  [/TFSA/, 'TFSA'],
  [/FHSA/, 'FHSA'],
  [/R?RIF/, 'RRIF'],
  [/LIRA/, 'LIRA'],
  [/R?RSP/, 'RRSP'],
  [/MARGIN|MRGN/, 'Margin'],
  [/CASH/, 'Cash'],
];

/**
 * Map a TD account type code to a Monarch investment subtype.
 *
 * @param typeCode - TD type code, e.g. `SDRSP`
 * @returns Monarch subtype
 */
export function monarchSubtypeFor(typeCode: string): string {
  const code = String(typeCode || '').toUpperCase();
  const rule = SUBTYPE_RULES.find(([pattern]) => pattern.test(code));
  return rule ? rule[1] : 'brokerage';
}

/**
 * Readable account type for display.
 *
 * @param typeCode - TD type code
 * @returns Label such as "RRSP", or the code itself when unknown
 */
export function typeLabelFor(typeCode: string): string {
  const code = String(typeCode || '').toUpperCase();
  const rule = TYPE_LABELS.find(([pattern]) => pattern.test(code));
  return rule ? rule[1] : code || 'Account';
}

/**
 * Name shown in the uploader and suggested for the Monarch account: the
 * user's nickname when set, otherwise the account type; always with the
 * currency side, because both sides of an account share the nickname.
 *
 * @param nickname - Nickname set on WebBroker (may be empty)
 * @param typeCode - TD type code
 * @param currency - `CAD` or `USD`
 * @returns Display name, e.g. "My RRSP (USD)"
 */
export function buildDisplayName(nickname: string, typeCode: string, currency: string): string {
  const base = nickname.trim() || `TD ${typeLabelFor(typeCode)}`;
  return currency ? `${base} (${currency})` : base;
}

/**
 * Normalize the raw account list.
 *
 * @param raw - Body of `/v2/accountsV2`
 * @returns Accounts with a usable id and number
 */
export function normalizeAccounts(raw: unknown): TdAccount[] {
  if (!Array.isArray(raw)) {
    throw new Error('TD WebBroker returned an unexpected account list.');
  }
  return (raw as TdRawAccount[])
    .filter(
      (account) => account && typeof account.id === 'string' && typeof account.number === 'string' && account.number,
    )
    .map((account) => {
      const typeCode = String(account.type?.acctType || account.type?.name || account.description || '');
      const currency = String(account.currency || '').toUpperCase();
      const nickname = String(account.nickName || '');
      return {
        accountId: account.number,
        apiId: account.id,
        groupNumber: String(account.groupNumber || ''),
        currency,
        typeCode,
        status: String(account.status || ''),
        nickname,
        displayName: buildDisplayName(nickname, typeCode, currency),
      };
    });
}
