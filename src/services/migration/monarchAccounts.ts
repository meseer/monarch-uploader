/**
 * Monarch Accounts
 * What can be migrated: every account in Monarch that has transactions
 */

import { countHistory, getHistoryAccounts, type HistoryAccount } from '../../api/monarchHistory';
import { readOnce } from '../../core/readCache';
import { getTodayLocal } from '../../core/utils';
import { listMappings, type Mapping } from '../setup/setupParts';
import { toDecimal, toWords, type BankAccount, type Decimal } from '../fistfulUploads/bankFacts';

/** What the history from there goes under */
export const MONARCH = 'monarch';

/** What Monarch says about an account */
export interface MonarchAccountFacts {
  id: string;
  name: string;
  /** Who holds it, as the user knows them */
  institution: string;
  last4?: string;
  type: BankAccount['type'];
  currency: string;
  balance?: Decimal;
  /** The day, YYYY-MM-DD */
  closed?: string;
  isHidden: boolean;
  isInNetWorth: boolean;
  /** This script does not sync it, so everything about it comes from there */
  isOnlyInMonarch: boolean;
}

export interface MonarchHistoryAccount extends MonarchAccountFacts {
  transactions: number;
}

/** For accounts that somebody added by hand */
const MANUAL = 'Manual accounts';
const COUNTS_AT_ONCE = 5;

function toType({ type, subtype }: HistoryAccount): BankAccount['type'] {
  switch (type?.name) {
    case 'depository':
      return subtype?.name.includes('saving') ? 'savings' : 'chequing';
    case 'credit':
      return 'credit_card';
    case 'brokerage':
      return 'investment';
    case 'loan':
      return subtype?.name.includes('line_of_credit') ? 'line_of_credit' : 'loan';
    case 'other_liability':
      return 'loan';
    default:
      return 'other';
  }
}

/** Monarch keeps no currency. The institution knows it, and otherwise the name can say so. */
const toCurrency = (name: string, known: string | undefined): string =>
  known ?? (/\bUSD?\b|\bUS\$/.test(name) ? 'USD' : 'CAD');

const toLast4 = (mask: string | null): { last4?: string } => {
  const last4 = mask?.replace(/[^0-9A-Za-z]/g, '').slice(-4);
  return last4 ? { last4 } : {};
};

async function countAll(accounts: Array<{ id: string }>, until: string): Promise<number[]> {
  const counts: number[] = [];
  for (let start = 0; start < accounts.length; start += COUNTS_AT_ONCE) {
    const some = accounts.slice(start, start + COUNTS_AT_ONCE);
    counts.push(...(await Promise.all(some.map(({ id }) => countHistory(id, until)))));
  }
  return counts;
}

const describe = (account: HistoryAccount, mapping: Mapping | undefined): MonarchAccountFacts => {
  const { id, displayName, mask, deactivatedAt, signedBalance, institution, credential } = account;
  const balance = toDecimal(signedBalance);
  return {
    id,
    name: toWords(displayName) ?? 'Account',
    institution: mapping?.institution ?? toWords(institution?.name) ?? toWords(credential?.institution?.name) ?? MANUAL,
    ...toLast4(mask),
    type: toType(account),
    currency: toCurrency(displayName, mapping?.currency),
    ...(balance === undefined ? {} : { balance }),
    ...(deactivatedAt ? { closed: deactivatedAt.slice(0, 10) } : {}),
    isHidden: Boolean(account.isHidden || account.hideFromList),
    isInNetWorth: account.includeInNetWorth !== false,
    isOnlyInMonarch: !mapping?.isSyncOn,
  };
};

/**
 * Every account in Monarch. Asked for once in a sync.
 * @throws When Monarch can't be reached or nobody is signed in there
 */
export async function describeMonarchAccounts(): Promise<MonarchAccountFacts[]> {
  const mappings = new Map(listMappings().map((mapping) => [mapping.monarchId, mapping]));
  const accounts = await readOnce('monarch-history-accounts', getHistoryAccounts);
  return accounts.map((account) => describe(account, mappings.get(account.id)));
}

/** @throws When Monarch can't be reached or nobody is signed in there */
export async function listMonarchAccounts(): Promise<MonarchHistoryAccount[]> {
  const accounts = await describeMonarchAccounts();
  const counts = await countAll(accounts, getTodayLocal());
  return accounts
    .map((account, index) => ({ ...account, transactions: counts[index] }))
    .filter(({ transactions }) => transactions > 0);
}

/** The account as Fistful keeps it */
export const toBankAccount = (account: MonarchAccountFacts): BankAccount => ({
  institution: MONARCH,
  number: account.id,
  name: account.name,
  heldAt: account.institution,
  type: account.type,
  currency: account.currency,
  ...(account.last4 ? { last4: account.last4 } : {}),
  ...(account.closed ? { closed: account.closed } : {}),
  ...(account.isHidden ? { hidden: true as const } : {}),
  ...(account.isInNetWorth ? {} : { notInTotals: true as const }),
});
