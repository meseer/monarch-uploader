/**
 * What Rogers Bank says about a card's activities, in the shape that all institutions share
 *
 * @module integrations/rogersbank/source/facts
 */

import {
  balanceToday,
  isMinus,
  negate,
  toDecimal,
  toWords,
  withIds,
  withoutGaps,
  type AccountFacts,
  type BankTransaction,
  type SkippedRow,
  type TransactionKind,
} from '../../../services/fistfulUploads/bankFacts';
import type { RogersAccountDetails } from './api';
import { getPendingIdFields, type RogersRawTransaction, type SeparatedActivities } from './transactions';

function findKind(tx: RogersRawTransaction, amount: string): TransactionKind {
  if (tx.activityClassification === 'FEES') return 'fee';
  if (tx.activityClassification === 'CASH' && tx.activityCategory === 'CASH') return 'cash';
  const words = [tx.activityClassification, tx.activityCategory, tx.activityType].join(' ').toUpperCase();
  if (words.includes('INTEREST')) return 'interest';
  if (words.includes('PAYMENT')) return 'card_payment';
  if (/REWARD|CASH ?BACK/.test(words)) return 'reward';
  return isMinus(amount) ? 'purchase' : 'refund';
}

function readForeign({ foreign }: RogersRawTransaction, amount: string): Partial<BankTransaction> {
  const value = toDecimal(foreign?.originalAmount?.value);
  const currency = foreign?.originalAmount?.currency;
  if (!foreign || !value || !currency) return {};
  const base = foreign.conversionRate;
  const rate = toDecimal(foreign.conversionMarkupRate || (typeof base === 'number' ? base : base?.parsedValue));
  const unsigned = isMinus(value) ? negate(value) : value;
  const fee = toDecimal(foreign.exchangeFee?.value);
  return {
    // The same sign as the amount
    original: {
      amount: isMinus(amount) ? negate(unsigned) : unsigned,
      currency,
      ...(rate && rate !== '0' ? { rate } : {}),
    },
    ...(fee && fee !== '0'
      ? { details: [{ name: 'Exchange fee', value: `${fee} ${foreign.exchangeFee?.currency ?? 'CAD'}` }] }
      : {}),
  };
}

function readActivity(tx: RogersRawTransaction, status: 'pending' | 'posted') {
  const charged = toDecimal(tx.amount?.value);
  const name = toWords(tx.merchant?.name);
  const description = toWords(tx.description) ?? name ?? toWords(tx.activityType);
  if (!tx.date || !charged || !description) return null;
  // Rogers says what was charged, so a purchase is positive there
  const amount = negate(charged);
  const code = toWords(tx.merchant?.categoryCode);
  const category = toWords(tx.merchant?.categoryDescription ?? tx.merchant?.category);
  const last4 = /(\d{4})$/.exec(tx.cardNumber ?? '')?.[1];
  const holder = toWords(tx.name?.nameOnCard);
  // A fee has the reference number of the purchase it belongs to
  const suffix = tx.activityClassification === 'FEES' ? ':fee' : '';
  return withoutGaps({
    id: tx.referenceNumber ? `${tx.referenceNumber}${suffix}` : undefined,
    matchKeys: [getPendingIdFields(tx).join('|') + suffix],
    status,
    date: tx.date,
    kind: findKind(tx, amount),
    bankType: toWords(tx.activityType),
    amount: { amount, currency: tx.amount?.currency ?? 'CAD' },
    ...readForeign(tx, amount),
    description,
    party: name ? { name } : undefined,
    bankCategory: code || category ? withoutGaps({ code, name: category }) : undefined,
    card: last4 || holder ? withoutGaps({ holder, last4 }) : undefined,
    raw: tx,
  });
}

/** Rogers' activities in the shape that all institutions share */
export async function toFacts(
  { settled, pending }: SeparatedActivities,
  details: RogersAccountDetails,
  { from, complete }: { from: string; complete: boolean },
): Promise<AccountFacts> {
  const skipped: SkippedRow[] = [];
  const rows = [
    ...settled.map((tx) => [tx, 'posted'] as const),
    ...pending.map((tx) => [tx, 'pending'] as const),
  ].flatMap(([tx, status]) => {
    const row = readActivity(tx, status);
    if (row) return [row];
    skipped.push(
      withoutGaps({
        date: tx.date,
        description: toWords(tx.merchant?.name),
        reason: 'It has no date, amount or description.',
      }),
    );
    return [];
  });
  const owed = toDecimal(details.balance);
  return {
    from,
    complete,
    transactions: await withIds(rows),
    balances: balanceToday(owed && negate(owed), toDecimal(details.creditLimit)),
    skipped,
  };
}
