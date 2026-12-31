/**
 * Contribution-type ("sub-account") keys.
 *
 * The portal identifies a contribution type only by a localized label, and the
 * label differs between pages even within one language (balance table:
 * `Regular` / `Régulières`; xlsx: `Regular account` / `Compte régulier`). A
 * stable, language-independent key is derived from the label's stem instead.
 *
 * @module integrations/ia/source/subAccounts
 */

import type { IaAccountRef } from './types';

/** Key used when a contract has no contribution-type split. */
export const ALL_SUB_KEY = 'all';

const FILLER_WORDS = new Set(['account', 'compte']);

/**
 * Lowercase, strip diacritics and filler words (`account` / `compte`).
 *
 * @param label - Label as shown by the portal
 * @returns Normalized label, e.g. `Compte régulier` → `regulier`
 */
export function normalizeSubLabel(label: string): string {
  return (label || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((word) => word && !FILLER_WORDS.has(word))
    .join(' ');
}

/**
 * Derive the language-independent key for a contribution-type label.
 *
 * Known stems map to fixed keys (`regular`, `employer`); anything else becomes a
 * slug of its normalized label, which is stable within one language only.
 *
 * @param label - Label as shown by the portal
 * @returns Key such as `regular`, `employer` or a slug
 */
export function subKeyFor(label: string): string {
  const normalized = normalizeSubLabel(label);
  if (/^regul/.test(normalized)) return 'regular';
  if (/^employ/.test(normalized)) return 'employer';
  return normalized.replace(/ /g, '-') || 'unknown';
}

/** True when the key came from the fixed dictionary (and is therefore language-stable). */
export function isKnownSubKey(subKey: string): boolean {
  return subKey === 'regular' || subKey === 'employer';
}

/**
 * Human-readable, language-independent label for a sub-account.
 *
 * @param subKey - Key from {@link subKeyFor}
 * @param portalLabel - Label as shown by the portal, used for unknown keys
 * @returns `Regular`, `Employer`, or the portal label
 */
export function subLabelFor(subKey: string, portalLabel: string): string {
  if (subKey === 'regular') return 'Regular';
  if (subKey === 'employer') return 'Employer';
  return (portalLabel || '').trim() || subKey;
}

const CONTRACT_LABELS: Record<string, string> = {
  reer: 'RRSP',
  rrsp: 'RRSP',
  celi: 'TFSA',
  tfsa: 'TFSA',
};

/**
 * Normalize a plan label so account names do not change with the portal language.
 *
 * @param label - Plan label from the portal (`RRSP` / `REER`, …)
 * @returns English label for known plan types, otherwise the trimmed input
 */
export function normalizeContractLabel(label: string): string {
  const trimmed = (label || '').trim();
  return CONTRACT_LABELS[trimmed.toLowerCase()] || trimmed;
}

/**
 * Split an account id into contract number, type code and contribution-type key.
 *
 * @param accountId - `{no}-{type}-{subKey}`
 * @returns The parts
 * @throws When the id does not have that shape
 */
export function parseAccountId(accountId: string): IaAccountRef {
  const match = String(accountId || '').match(/^(\d+)-([A-Za-z]+)-(.+)$/);
  if (!match) throw new Error(`Invalid iA account id: "${accountId}".`);
  return { no: match[1], type: match[2], subKey: match[3] };
}
