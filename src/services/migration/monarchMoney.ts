/**
 * Monarch Money
 * What an amount in Monarch means. Monarch keeps no currency, but this script
 * leaves tags and notes there that tell. They differ by the type of account:
 * - an investment account has the amount in the currency of the trade
 * - any other account has it in its own currency, and the notes have what the
 *   shop charged
 */

import type { HistoryTransaction } from '../../api/monarchHistory';
import {
  isMinus,
  negate,
  toDecimal,
  type BankAccount,
  type BankTransaction,
  type Decimal,
} from '../../integrations/accountFacts';

type Money = Pick<BankTransaction, 'amount' | 'original' | 'fees'> & { kind?: 'buy' | 'sell' };

const NUMBER = String.raw`([\d,]+(?:\.\d+)?)`;
/** "Amount: 29.29 EUR (rate: 1.610106)" from Wealthsimple, "99.77 USD @ 1.3622" from Rogers */
const CHARGED = [
  new RegExp(String.raw`^Amount: ${NUMBER} ([A-Z]{3}) \(rate: ${NUMBER}\)`, 'm'),
  new RegExp(String.raw`^${NUMBER} ([A-Z]{3}) @ (?:${NUMBER}|N/A|pending)$`, 'm'),
];
/** "Total USD$250.5", "Dividend on XYZ: CAD$12.3" */
const LABELED = new RegExp(String.raw`(?:^Total |: )([A-Z]{3})\$${NUMBER}`, 'gm');
const TOTAL = new RegExp(String.raw`^Total: ${NUMBER} ([A-Z]{3})\b`, 'm');
const AMOUNT_IN = /^Amount in ([A-Z]{3})$/m;
const EXCHANGE = new RegExp(String.raw`^(Bought|Sold) ${NUMBER} ([A-Z]{3}) @ ${NUMBER}$`, 'm');
const ORDER = new RegExp(
  String.raw`^(Buy|Sell)\b.*\nFilled ${NUMBER} @ ${NUMBER}, fees: ${NUMBER} [A-Z]{3}\nTotal: `,
  'm',
);
const STATEMENT = /^[A-Z_]*_(BUY|SELL):/;

const names = new Intl.DisplayNames(['en'], { type: 'currency', fallback: 'none' });
const isCurrency = (code: string): boolean => /^[A-Z]{3}$/.test(code) && names.of(code) !== undefined;

const absolute = (amount: Decimal): Decimal => (isMinus(amount) ? negate(amount) : amount);
const withSign = (amount: Decimal, isNegative: boolean): Decimal =>
  isNegative ? negate(absolute(amount)) : absolute(amount);
const toNumber = (text: string): number => Number(text.replace(/,/g, ''));
const isNear = (one: number, other: number, within: number): boolean =>
  Math.abs(Math.abs(one) - Math.abs(other)) <= within;

/** What the shop charged, when that was in another currency than the account's */
function readCharge(notes: string, amount: Decimal, currency: string): BankTransaction['original'] {
  const found = CHARGED.map((pattern) => pattern.exec(notes)).find((match) => match && match[2] !== currency);
  const charged = found && toDecimal(found[1]);
  if (!found || !charged || !isCurrency(found[2])) return undefined;
  const rate = toDecimal(found[3]);
  return { amount: withSign(charged, isMinus(amount)), currency: found[2], ...(rate && rate !== '0' ? { rate } : {}) };
}

/** The notes come first: a tag can be left from when the transaction was still expected */
function findCurrency(notes: string, tags: HistoryTransaction['tags'], amount: Decimal): string | undefined {
  const size = Number(amount);
  const labeled = [...notes.matchAll(LABELED)].find((match) => isNear(toNumber(match[2]), size, 0.01))?.[1];
  const total = TOTAL.exec(notes);
  const said =
    AMOUNT_IN.exec(notes)?.[1] ?? labeled ?? (total && isNear(toNumber(total[1]), size, 0.01) ? total[2] : undefined);
  if (said && isCurrency(said)) return said;
  const tagged = (tags ?? []).map(({ name }) => name).filter(isCurrency);
  return tagged.length === 1 ? tagged[0] : undefined;
}

/** Monarch has the side in the account's currency. The institution counts it in the other one. */
function readExchange(notes: string, amount: Decimal, currency: string): Money | undefined {
  const match = EXCHANGE.exec(notes);
  const moved = match && toDecimal(match[2]);
  if (!match || !moved || !isCurrency(match[3])) return undefined;
  const [size, other, rate] = [Number(amount), Number(moved), toNumber(match[4])];
  const fits = [other * rate, other / rate].some((value) => isNear(value, size, Math.abs(size) * 0.02));
  if (!fits) return undefined;
  const isSold = match[1] === 'Sold';
  return {
    amount: { amount: withSign(moved, isSold), currency: match[3] },
    original: { amount: withSign(amount, isSold), currency },
  };
}

/** A purchase takes money out of the account. Some institutions' purchases are positive in Monarch. */
function readTrade(description: string, notes: string, amount: Decimal, currency: string, isPart: boolean): Money {
  const order = ORDER.exec(notes);
  const side = (STATEMENT.exec(description)?.[1] ?? order?.[1])?.toLowerCase() as 'buy' | 'sell' | undefined;
  if (!side) return { amount: { amount, currency } };
  const signed = withSign(amount, side === 'buy');
  // An order's total comes without what it cost to place it
  const fee = !isPart && order ? toDecimal(order[4]) : undefined;
  if (!fee || fee === '0') return { amount: { amount: signed, currency }, kind: side };
  return {
    amount: { amount: toDecimal((Number(signed) - Number(fee)).toFixed(2))!, currency },
    fees: [{ amount: negate(fee), currency, name: 'Commission' }],
    kind: side,
  };
}

export function readMoney(
  transaction: HistoryTransaction,
  amount: Decimal,
  description: string,
  account: Pick<BankAccount, 'type'> & { currency: string },
): Money {
  const notes = transaction.notes ?? '';
  // The notes of a split are about all of it
  const isPart = transaction.isSplitTransaction;
  if (account.type !== 'investment') {
    const original = isPart ? undefined : readCharge(notes, amount, account.currency);
    return { amount: { amount, currency: account.currency }, ...(original ? { original } : {}) };
  }
  const exchange = isPart ? undefined : readExchange(notes, amount, account.currency);
  if (exchange) return exchange;
  const currency = findCurrency(notes, transaction.tags, amount) ?? account.currency;
  return readTrade(description, notes, amount, currency, isPart);
}
