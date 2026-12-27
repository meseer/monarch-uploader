/**
 * Bank Facts
 *
 * What an institution says about an account, in one shape for all of them and
 * without anything that Monarch needs, such as its categories.
 */

import { encodeText, toHex } from '../../core/locking';

/** Exact decimal text, such as -12.5. Minus is money that left the account. */
export type Decimal = string;
/** A calendar day where the account is, YYYY-MM-DD */
type Day = string;

export interface Money {
  amount: Decimal;
  currency: string;
}

export interface BankAccount {
  institution: string;
  /** Tells the institution's accounts apart */
  number: string;
  /** The institution's own name for it */
  name: string;
  type: 'chequing' | 'savings' | 'credit_card' | 'line_of_credit' | 'investment' | 'other';
  /** The institution's own type, word for word */
  bankType?: string;
  /** Registered plan, such as tfsa or rrsp */
  plan?: string;
  currency: string;
  last4?: string;
  opened?: Day;
}

export type TransactionKind =
  | 'purchase'
  | 'refund'
  | 'payment'
  | 'card_payment'
  | 'transfer'
  | 'cash'
  | 'interest'
  | 'dividend'
  | 'reward'
  | 'grant'
  | 'fee'
  | 'tax'
  | 'buy'
  | 'sell'
  | 'conversion'
  | 'other';

export interface Security {
  type: 'stock' | 'etf' | 'fund' | 'bond' | 'option' | 'crypto' | 'cash' | 'other';
  /** The institution's own id for it */
  id?: string;
  symbol?: string;
  name?: string;
  currency?: string;
}

export interface BankTransaction {
  id: string;
  /** made: the institution gives no id */
  idFrom: 'bank' | 'made';
  /** What the pending and the posted version of one row have in common, best guess first */
  matchKeys?: string[];
  status: 'pending' | 'posted';
  date: Day;
  settled?: Day;
  kind: TransactionKind;
  bankType?: string;
  /** The change in the account's cash, fees included. Left out when no money moves. */
  amount?: Money;
  /** The same money, with the same sign, in another currency */
  original?: Money & { rate?: Decimal };
  /** Already inside the amount. Minus is what the user paid. */
  fees?: Array<Money & { name?: string }>;
  /** The institution's wording, unedited */
  description: string;
  party?: { name: string };
  bankCategory?: { code?: string; name?: string };
  card?: { holder?: string; last4?: string };
  securities?: Array<{ security: Security; quantity?: Decimal; price?: Money }>;
  /** Extra lines to show */
  details?: Array<{ name: string; value: string }>;
  /** The institution's own record */
  raw?: unknown;
}

/** Balances of one day, or of a whole month from the 1st */
export interface Balances {
  what: 'balances';
  /** YYYY-MM-DD or YYYY-MM */
  period: string;
  currency: string;
  /** Minus is money owed */
  points: Array<{ date: Day; amount: Decimal; limit?: Decimal }>;
}

/** A row that could not be read */
export interface SkippedRow {
  date?: Day;
  description?: string;
  reason: string;
}

export interface AccountFacts {
  /** The first month (YYYY-MM) that was read whole */
  from: string;
  /** Whether the list was read to its end */
  complete: boolean;
  transactions: BankTransaction[];
  balances: Balances[];
  skipped: SkippedRow[];
}

/** What an institution has to give so that its transactions can go to Fistful as well */
export interface BankFactsReader<Api = never> {
  /** @param known - What the sync knows of the account, for one that is not listed any more */
  describeAccount(
    api: Api,
    accountId: string,
    displayName: string,
    known?: Record<string, unknown>,
  ): Promise<BankAccount>;
  /** @param from - The first month (YYYY-MM) to read. Without it, everything there is. */
  read(api: Api, accountId: string, from?: string): Promise<AccountFacts>;
}

const DECIMAL = /^([+-]?)(\d+)(?:\.(\d*))?$/;

/**
 * Exact decimal text, spelled the same way every time: 12.30 becomes 12.3, and -0 becomes 0
 * @returns undefined when there is no number
 */
export function toDecimal(value: unknown): Decimal | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  // A tiny number is written with an exponent otherwise
  const text = typeof value === 'number' ? value.toFixed(10) : String(value).replace(/,/g, '').trim();
  const match = DECIMAL.exec(text);
  if (!match) return undefined;
  const whole = match[2].replace(/^0+(?=\d)/, '');
  const rest = (match[3] ?? '').replace(/0+$/, '');
  const amount = rest ? `${whole}.${rest}` : whole;
  return match[1] === '-' && amount !== '0' ? `-${amount}` : amount;
}

export const negate = (amount: Decimal): Decimal => {
  if (amount === '0') return amount;
  return amount.startsWith('-') ? amount.slice(1) : `-${amount}`;
};

export const isMinus = (amount: Decimal): boolean => amount.startsWith('-');

const MOST_WORDS = 500;

/** @returns undefined when there is nothing in it */
export function toWords(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  return String(value).trim().slice(0, MOST_WORDS) || undefined;
}

/** Leaves out what the institution did not give */
export function withoutGaps<T extends object>(value: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };
}

type WithoutId = Omit<BankTransaction, 'id' | 'idFrom'> & { id?: string };

/** Day, money, wording and securities. Not what can change while a row settles, such as its status. */
const describeRow = ({ date, kind, amount, description, securities = [] }: WithoutId): string =>
  JSON.stringify([
    date,
    kind,
    amount?.amount ?? '',
    amount?.currency ?? '',
    description.toLowerCase().replace(/\s+/g, ' ').trim(),
    ...securities.map(({ security, quantity }) => [
      security.id ?? security.symbol ?? security.name ?? '',
      quantity ?? '',
    ]),
  ]);

async function shortHash(text: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encodeText(text))).slice(0, 16));
}

/**
 * Give every row an id that is the same the next time. Equal rows get a count,
 * so two equal coffees on one day stay two. Needs everything the institution
 * listed for these days at once.
 */
export async function withIds(rows: WithoutId[]): Promise<BankTransaction[]> {
  const counts = new Map<string, number>();
  const next = (key: string): number => {
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count;
  };
  return Promise.all(
    rows.map(async (row): Promise<BankTransaction> => {
      if (row.id) {
        const count = next(`id ${row.id}`);
        return { ...row, id: count === 1 ? row.id : `${row.id}#${count}`, idFrom: 'bank' };
      }
      const looks = describeRow(row);
      return { ...row, id: `made:${await shortHash(`${looks}|${next(looks)}`)}`, idFrom: 'made' };
    }),
  );
}
