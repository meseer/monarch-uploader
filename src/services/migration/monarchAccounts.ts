/**
 * Monarch Accounts
 * What can be migrated: every account in Monarch that has transactions
 */

import { countHistory, getHistoryAccounts, type HistoryAccount } from '../../api/monarchHistory';
import { getTodayLocal } from '../../core/utils';
import { listMappings } from '../setup/setupParts';
import { toDecimal, toWords, type BankAccount, type Decimal } from '../fistfulUploads/bankFacts';

export interface MonarchHistoryAccount {
  id: string;
  name: string;
  /** Who holds it, as the user knows them */
  institution: string;
  last4?: string;
  type: BankAccount['type'];
  currency: string;
  transactions: number;
  balance?: Decimal;
  isClosed: boolean;
  /** This script does not sync it, so nothing new will follow */
  isHistoryOnly: boolean;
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
      return subtype?.name.includes('line_of_credit') ? 'line_of_credit' : 'other';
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

async function countAll(accounts: HistoryAccount[], until: string): Promise<number[]> {
  const counts: number[] = [];
  for (let start = 0; start < accounts.length; start += COUNTS_AT_ONCE) {
    const some = accounts.slice(start, start + COUNTS_AT_ONCE);
    counts.push(...(await Promise.all(some.map(({ id }) => countHistory(id, until)))));
  }
  return counts;
}

/** @throws When Monarch can't be reached or nobody is signed in there */
export async function listMonarchAccounts(): Promise<MonarchHistoryAccount[]> {
  const today = getTodayLocal();
  const mappings = new Map(listMappings().map((mapping) => [mapping.monarchId, mapping]));
  const accounts = await getHistoryAccounts();
  const counts = await countAll(accounts, today);
  return accounts
    .map((account, index): MonarchHistoryAccount => {
      const { id, displayName, mask, deactivatedAt, signedBalance, institution, credential } = account;
      const mapping = mappings.get(id);
      const balance = toDecimal(signedBalance);
      return {
        id,
        name: toWords(displayName) ?? 'Account',
        institution:
          mapping?.institution ?? toWords(institution?.name) ?? toWords(credential?.institution?.name) ?? MANUAL,
        ...toLast4(mask),
        type: toType(account),
        currency: toCurrency(displayName, mapping?.currency),
        transactions: counts[index],
        ...(balance === undefined ? {} : { balance }),
        isClosed: deactivatedAt !== null,
        isHistoryOnly: !mapping,
      };
    })
    .filter(({ transactions }) => transactions > 0);
}
