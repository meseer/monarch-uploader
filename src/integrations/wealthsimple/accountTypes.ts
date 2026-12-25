/**
 * Wealthsimple to Monarch Account Type Mappings
 * Maps Wealthsimple account types to corresponding Monarch account type/subtype pairs
 * Also provides human-readable display names for account types
 */

import type { AccountGroup } from '../types';

interface MonarchAccountTypeMapping {
  type: string;
  subtype: string;
}

/**
 * Map Wealthsimple account types to human-readable display names
 * Used when generating default account names when user hasn't set a nickname
 */
const WEALTHSIMPLE_ACCOUNT_TYPE_DISPLAY_NAMES = {
  // Investment accounts - Managed
  MANAGED_RESP_FAMILY: 'Managed Family RESP',
  MANAGED_JOINT_RESP_FAMILY: 'Managed Family RESP',
  MANAGED_RESP: 'Managed RESP',
  MANAGED_PORTFOLIO_RESP_FAMILY: 'Managed Family RESP',
  MANAGED_PORTFOLIO_JOINT_RESP_FAMILY: 'Managed Family RESP',
  MANAGED_PORTFOLIO_RESP: 'Managed RESP',
  MANAGED_PORTFOLIO_JOINT_RESP: 'Managed RESP',
  MANAGED_RESP_INDIVIDUAL: 'Managed RESP',
  MANAGED_RESP_INDIVIDUAL_SELF: 'Managed RESP',
  MANAGED_RESP_INDIVIDUAL_OTHER: 'Managed RESP',
  MANAGED_JOINT_RESP_INDIVIDUAL_OTHER: 'Managed RESP',
  MANAGED_PORTFOLIO_RESP_INDIVIDUAL_SELF: 'Managed RESP',
  MANAGED_PORTFOLIO_RESP_INDIVIDUAL_OTHER: 'Managed RESP',
  MANAGED_PORTFOLIO_JOINT_RESP_INDIVIDUAL_OTHER: 'Managed RESP',
  MANAGED_NON_REGISTERED: 'Managed Non-Registered',
  MANAGED_TFSA: 'Managed TFSA',
  MANAGED_RRSP: 'Managed RRSP',

  // Investment accounts - Self-directed
  SELF_DIRECTED_RESP_FAMILY: 'Self Directed Family RESP',
  SELF_DIRECTED_JOINT_RESP_FAMILY: 'Self Directed Family RESP',
  SELF_DIRECTED_RESP: 'Self Directed RESP',
  SELF_DIRECTED_RESP_INDIVIDUAL: 'Self Directed RESP',
  SELF_DIRECTED_RESP_INDIVIDUAL_SELF: 'Self Directed RESP',
  SELF_DIRECTED_RESP_INDIVIDUAL_OTHER: 'Self Directed RESP',
  SELF_DIRECTED_JOINT_RESP_INDIVIDUAL_OTHER: 'Self Directed RESP',
  SELF_DIRECTED_NON_REGISTERED: 'Self Directed Non-Registered',
  SELF_DIRECTED_NON_REGISTERED_MARGIN: 'Self Directed Non-Registered Margin',
  SELF_DIRECTED_TFSA: 'Self Directed TFSA',
  SELF_DIRECTED_RRSP: 'Self Directed RRSP',
  SELF_DIRECTED_CRYPTO: 'Self Directed Crypto',

  // Cash accounts
  CASH: 'Cash',
  CASH_USD: 'Cash USD',
  // Youth Cash accounts behave like regular CASH accounts but are opened for
  // kids and teenagers (raw Wealthsimple type is the same `ca_cash_msb`).
  YOUTH_CASH: 'Youth Cash',
  // Business chequing (raw type `ca_cash_corporate`) behaves like CASH
  BUSINESS_CHEQUING: 'Business Chequing',

  // High-interest savings accounts
  // Wealthsimple models these as automated portfolios, but they behave as
  // savings accounts (no holdings, interest-bearing), so they map to depository.
  HISA_PORTFOLIO_NON_REGISTERED: 'HISA Non-Registered',
  HISA_PORTFOLIO_NON_REGISTERED_USD: 'HISA Non-Registered USD',

  // Credit cards
  CREDIT_CARD: 'Credit Card',

  // Loans
  PORTFOLIO_LINE_OF_CREDIT: 'Portfolio Line of Credit',
} as const;

/**
 * Map Wealthsimple account types to Monarch type/subtype
 */
const WEALTHSIMPLE_TO_MONARCH_ACCOUNT_TYPES: Record<string, MonarchAccountTypeMapping> = {
  // Investment accounts - Managed
  MANAGED_RESP_FAMILY: { type: 'brokerage', subtype: 'resp' },
  MANAGED_JOINT_RESP_FAMILY: { type: 'brokerage', subtype: 'resp' },
  MANAGED_RESP: { type: 'brokerage', subtype: 'resp' },
  MANAGED_PORTFOLIO_RESP_FAMILY: { type: 'brokerage', subtype: 'resp' },
  MANAGED_PORTFOLIO_JOINT_RESP_FAMILY: { type: 'brokerage', subtype: 'resp' },
  MANAGED_PORTFOLIO_RESP: { type: 'brokerage', subtype: 'resp' },
  MANAGED_PORTFOLIO_JOINT_RESP: { type: 'brokerage', subtype: 'resp' },
  MANAGED_RESP_INDIVIDUAL: { type: 'brokerage', subtype: 'resp' },
  MANAGED_RESP_INDIVIDUAL_SELF: { type: 'brokerage', subtype: 'resp' },
  MANAGED_RESP_INDIVIDUAL_OTHER: { type: 'brokerage', subtype: 'resp' },
  MANAGED_JOINT_RESP_INDIVIDUAL_OTHER: { type: 'brokerage', subtype: 'resp' },
  MANAGED_PORTFOLIO_RESP_INDIVIDUAL_SELF: { type: 'brokerage', subtype: 'resp' },
  MANAGED_PORTFOLIO_RESP_INDIVIDUAL_OTHER: { type: 'brokerage', subtype: 'resp' },
  MANAGED_PORTFOLIO_JOINT_RESP_INDIVIDUAL_OTHER: { type: 'brokerage', subtype: 'resp' },
  MANAGED_NON_REGISTERED: { type: 'brokerage', subtype: 'brokerage' },
  MANAGED_TFSA: { type: 'brokerage', subtype: 'tfsa' },
  MANAGED_RRSP: { type: 'brokerage', subtype: 'rrsp' },

  // Investment accounts - Self-directed
  SELF_DIRECTED_RESP_FAMILY: { type: 'brokerage', subtype: 'resp' },
  SELF_DIRECTED_JOINT_RESP_FAMILY: { type: 'brokerage', subtype: 'resp' },
  SELF_DIRECTED_RESP: { type: 'brokerage', subtype: 'resp' },
  SELF_DIRECTED_RESP_INDIVIDUAL: { type: 'brokerage', subtype: 'resp' },
  SELF_DIRECTED_RESP_INDIVIDUAL_SELF: { type: 'brokerage', subtype: 'resp' },
  SELF_DIRECTED_RESP_INDIVIDUAL_OTHER: { type: 'brokerage', subtype: 'resp' },
  SELF_DIRECTED_JOINT_RESP_INDIVIDUAL_OTHER: { type: 'brokerage', subtype: 'resp' },
  SELF_DIRECTED_NON_REGISTERED: { type: 'brokerage', subtype: 'brokerage' },
  SELF_DIRECTED_NON_REGISTERED_MARGIN: { type: 'brokerage', subtype: 'brokerage' },
  SELF_DIRECTED_TFSA: { type: 'brokerage', subtype: 'tfsa' },
  SELF_DIRECTED_RRSP: { type: 'brokerage', subtype: 'rrsp' },
  SELF_DIRECTED_CRYPTO: { type: 'brokerage', subtype: 'cryptocurrency' },

  // Cash accounts
  CASH: { type: 'depository', subtype: 'checking' },
  CASH_USD: { type: 'depository', subtype: 'checking' },
  YOUTH_CASH: { type: 'depository', subtype: 'checking' },
  BUSINESS_CHEQUING: { type: 'depository', subtype: 'checking' },

  // High-interest savings accounts
  HISA_PORTFOLIO_NON_REGISTERED: { type: 'depository', subtype: 'savings' },
  HISA_PORTFOLIO_NON_REGISTERED_USD: { type: 'depository', subtype: 'savings' },

  // Credit cards
  CREDIT_CARD: { type: 'credit', subtype: 'credit_card' },

  // Loans
  PORTFOLIO_LINE_OF_CREDIT: { type: 'loan', subtype: 'line_of_credit' },
};

/**
 * Get Monarch account type mapping for a Wealthsimple account type
 */
export function getMonarchAccountTypeMapping(wealthsimpleType: string): MonarchAccountTypeMapping | null {
  return WEALTHSIMPLE_TO_MONARCH_ACCOUNT_TYPES[wealthsimpleType] || null;
}

/**
 * Whether the uploader knows how to map a Wealthsimple account type to Monarch.
 * Accounts of other types still upload a balance in a full sync, but they belong
 * to no sync group and get no transaction sync.
 */
export function isSupportedWealthsimpleAccountType(wealthsimpleType: string): boolean {
  return getMonarchAccountTypeMapping(wealthsimpleType) !== null;
}

const mapsTo = (wealthsimpleType: string | null | undefined, ...monarchTypes: string[]): boolean => (
  monarchTypes.includes(getMonarchAccountTypeMapping(wealthsimpleType ?? '')?.type ?? '')
);

/** Accounts with positions: self-directed, managed and crypto */
export const isInvestmentType = (type?: string | null): boolean => mapsTo(type, 'brokerage');

/** Managed portfolios, whose positions come from a different request */
export const isManagedType = (type?: string | null): boolean => isInvestmentType(type) && type!.startsWith('MANAGED_');

/** Chequing and savings accounts, whose balance is never negative */
export const isCashLikeType = (type?: string | null): boolean => mapsTo(type, 'depository');

/** Accounts Wealthsimple has no balance history for: it is rebuilt from their transactions */
export const needsBalanceReconstruction = (type?: string | null): boolean => mapsTo(type, 'credit', 'loan');

/** Accounts whose transactions can be pending: all but the line of credit */
export const hasPendingTransactions = (type?: string | null): boolean => (
  isSupportedWealthsimpleAccountType(type ?? '') && !mapsTo(type, 'loan')
);

/**
 * Get human-readable display name for a Wealthsimple account type
 * Falls back to the raw type if no mapping exists
 */
export function getAccountTypeDisplayName(wealthsimpleType: string): string {
  return (WEALTHSIMPLE_ACCOUNT_TYPE_DISPLAY_NAMES as Record<string, string>)[wealthsimpleType] || wealthsimpleType;
}

/**
 * Account groups offered by the "Sync All" menu, so a user can sync one kind
 * of account at a time. Spend & Save follows Wealthsimple's own grouping
 * (chequing, savings, credit card and the line of credit); Investing also
 * takes crypto, which Wealthsimple lists separately.
 *
 * They are derived from the Monarch type each account maps to, so a newly
 * mapped Wealthsimple type joins the right group without a second list. An
 * unmapped type is in none, and only synced with all accounts.
 */
const inGroup = (...monarchTypes: string[]) => ({ type }: Record<string, unknown>): boolean => (
  monarchTypes.includes(getMonarchAccountTypeMapping(type as string)?.type ?? '')
);

export const ACCOUNT_GROUPS: AccountGroup[] = [
  {
    id: 'spend-save',
    label: 'Spend & Save',
    description: 'Chequing, savings, credit card and line of credit',
    includes: inGroup('credit', 'depository', 'loan'),
  },
  {
    id: 'investing',
    label: 'Investing',
    description: 'Investment accounts, including crypto',
    includes: inGroup('brokerage'),
  },
];

const SETTINGS_ORDER = ['credit', 'depository', 'brokerage'];

/** Order of accounts in settings: cards, then cash, then investments, then the rest. */
export function compareAccountTypes(a: Record<string, unknown>, b: Record<string, unknown>): number {
  const rank = ({ type }: Record<string, unknown>): number => {
    const mapping = getMonarchAccountTypeMapping(type as string);
    if (!mapping) return SETTINGS_ORDER.length + 1;
    const index = SETTINGS_ORDER.indexOf(mapping.type);
    return index === -1 ? SETTINGS_ORDER.length : index;
  };
  return rank(a) - rank(b);
}
