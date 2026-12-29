/**
 * Bank Facts
 *
 * What an institution says about an account, in one shape for all of them and
 * without anything that Monarch needs, such as its categories.
 */

import { encodeText, toHex } from '../../core/locking';
import { getTodayLocal } from '../../core/utils';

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
  type: 'chequing' | 'savings' | 'credit_card' | 'line_of_credit' | 'loan' | 'investment' | 'other';
  /** The institution's own type, word for word */
  bankType?: string;
  /** Registered plan, such as tfsa or rrsp */
  plan?: string;
  currency: string;
  last4?: string;
  opened?: Day;
  closed?: Day;
  /** Only for history from another app: the user had it out of their list there */
  hidden?: true;
  /** Only for history from another app: the user had it left out of their net worth */
  notInTotals?: true;
  /** Who holds the account, when the history comes from another app */
  heldAt?: string;
  /** The account with its history from another app. The two are shown as one. */
  continues?: { institution: string; number: string };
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
  market?: string;
  currency?: string;
}

/** What the user had made of a transaction in another app */
export interface Carried {
  from: 'monarch';
  category?: { id: string; name: string; group?: string; type?: 'income' | 'expense' | 'transfer'; icon?: string };
  tags?: Array<{ id: string; name: string; color?: string }>;
  notes?: string;
  hidden?: true;
  needsReview?: true;
  recurring?: true;
  goal?: string;
  /** Whose it is, if somebody chose that */
  member?: string;
  /** The transaction that this is one part of. All parts add up to it. */
  partOf?: string;
  /** How many files stayed there */
  attachments?: number;
}

export interface BankTransaction {
  id: string;
  /** made: the institution gives no id */
  idFrom: 'bank' | 'made';
  /** What the pending and the posted version of one row have in common, best guess first */
  matchKeys?: string[];
  /** expected: nothing happened yet, as with an open order */
  status: 'pending' | 'posted' | 'expected';
  date: Day;
  settled?: Day;
  /** The exact time, as an ISO timestamp */
  at?: string;
  kind: TransactionKind;
  bankType?: string;
  /** The change in the account's cash, fees included. Left out when no money moves. */
  amount?: Money;
  /** The amount is the institution's estimate */
  estimated?: true;
  /** The same money, with the same sign, in another currency */
  original?: Money & { rate?: Decimal };
  /** Already inside the amount. Minus is what the user paid. */
  fees?: Array<Money & { name?: string }>;
  /** The institution's wording, unedited */
  description: string;
  party?: { name: string };
  /** A message that somebody typed */
  memo?: string;
  bankCategory?: { code?: string; name?: string };
  card?: { holder?: string; last4?: string };
  securities?: Array<{ security: Security; quantity?: Decimal; price?: Money }>;
  /** Only for history from another app */
  carried?: Carried;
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

export interface Position {
  security: Security;
  /** Minus for what was sold short, and for cash that is owed */
  quantity: Decimal;
  /** Of one */
  averageCost?: Money;
  /** Of all of it */
  value?: Money;
}

/** Everything held on one day, cash included. Always the whole list. */
export interface Holdings {
  what: 'holdings';
  date: Day;
  positions: Position[];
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
  /** Left out when there are none, or not all of them could be read */
  holdings?: Holdings;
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

export type RowWithoutId = Omit<BankTransaction, 'id' | 'idFrom'> & {
  id?: string;
  /** What stays the same the next time, for a row without an id whose wording can change */
  looks?: string;
};

/** The balance as the institution shows it now. Minus is money owed. */
export function balanceToday(amount: Decimal | undefined, limit?: Decimal, currency = 'CAD'): Balances[] {
  if (!amount) return [];
  const date = getTodayLocal();
  return [
    {
      what: 'balances',
      period: date,
      currency,
      points: [withoutGaps({ date, amount, limit })],
    },
  ];
}

/** Daily balances as whole months. The days have to start on the 1st of the first month. */
export function balancesByMonth(days: Array<{ date: Day; amount?: Decimal }>, currency = 'CAD'): Balances[] {
  const months = new Map<string, Balances>();
  for (const { date, amount } of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    if (!amount) continue;
    const period = date.slice(0, 7);
    const month: Balances = months.get(period) ?? {
      what: 'balances',
      period,
      currency,
      points: [],
    };
    // The later one of two for the same day is the newer one
    month.points = [...month.points.filter((point) => point.date !== date), { date, amount }];
    months.set(period, month);
  }
  return [...months.values()];
}

/** Day, money, wording and securities. Not what can change while a row settles, such as its status. */
const describeRow = ({ date, kind, amount, description, securities = [] }: RowWithoutId): string =>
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
export async function withIds(rows: RowWithoutId[]): Promise<BankTransaction[]> {
  const counts = new Map<string, number>();
  const next = (key: string): number => {
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count;
  };
  return Promise.all(
    rows.map(async ({ looks: ownLooks, ...row }): Promise<BankTransaction> => {
      if (row.id) {
        const count = next(`id ${row.id}`);
        return {
          ...row,
          id: count === 1 ? row.id : `${row.id}#${count}`,
          idFrom: 'bank',
        };
      }
      const looks = ownLooks ?? describeRow(row);
      return {
        ...row,
        id: `made:${await shortHash(`${looks}|${next(looks)}`)}`,
        idFrom: 'made',
      };
    }),
  );
}
