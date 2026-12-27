/**
 * Rogers Bank → Fistful: what the bank says about the card and its activities
 *
 * @module integrations/rogersbank/sinks/fistful/bankFacts
 */

import { formatDate, getTodayLocal } from '../../../../core/utils';
import {
  isMinus,
  negate,
  toDecimal,
  toWords,
  withIds,
  withoutGaps,
  type BankFactsReader,
  type BankTransaction,
  type SkippedRow,
  type TransactionKind,
} from '../../../../services/fistfulUploads/bankFacts';
import type { RogersAccountDetails, RogersBankApi } from '../../source/api';
import { separateActivities, type RogersRawTransaction } from '../../source/transactions';
import { getPendingIdFields } from '../monarch/transactions';

/** When Rogers does not say when the account was opened. Rogers Bank opened in 2013. */
const FIRST_MONTH = '2013-01';
/** Each round reads up to 1000 activities */
const MOST_ROUNDS = 50;

/** Last day of the current month: Rogers dates some activities ahead of today */
function getEndOfCurrentMonth(): string {
  const now = new Date();
  return formatDate(new Date(now.getFullYear(), now.getMonth() + 1, 0));
}

/**
 * Every activity from this day on. Rogers gives the newest 1000 of a date
 * range, so the rest is asked for with an earlier end.
 */
async function readActivities(
  api: RogersBankApi,
  accountId: string,
  fromDate: string,
): Promise<{ activities: RogersRawTransaction[]; complete: boolean }> {
  const activities: RogersRawTransaction[] = [];
  let toDate = getEndOfCurrentMonth();
  for (let round = 0; round < MOST_ROUNDS; round += 1) {
    const { transactions, truncated } = await api.getTransactions(accountId, fromDate, toDate);
    if (!truncated) return { activities: [...activities, ...transactions], complete: true };
    // The oldest day may be cut off in the middle, so it is read again as a whole
    const oldest = transactions
      .map(({ date }) => date ?? '')
      .filter(Boolean)
      .sort()[0];
    const wholeDays = transactions.filter(({ date }) => date !== oldest);
    activities.push(...wholeDays);
    if (!oldest || wholeDays.length === 0 || oldest <= fromDate) break;
    toDate = oldest;
  }
  return { activities, complete: false };
}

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

const bankFacts: BankFactsReader<RogersBankApi> = {
  async describeAccount(api, accountId, displayName) {
    const { openedDate } = await api.getAccountDetails(accountId);
    return withoutGaps({
      institution: 'rogersbank',
      number: accountId,
      name: displayName,
      type: 'credit_card' as const,
      currency: 'CAD',
      opened: openedDate?.slice(0, 10),
    });
  },

  async read(api, accountId, from) {
    const details: RogersAccountDetails = await api.getAccountDetails(accountId);
    const firstMonth = from ?? details.openedDate?.slice(0, 7) ?? FIRST_MONTH;
    const { activities, complete } = await readActivities(api, accountId, `${firstMonth}-01`);
    const { settled, pending } = separateActivities(activities);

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
    const limit = toDecimal(details.creditLimit);
    const today = getTodayLocal();
    return {
      from: firstMonth,
      complete,
      transactions: await withIds(rows),
      balances: owed
        ? [
            {
              what: 'balances',
              period: today,
              currency: 'CAD',
              points: [withoutGaps({ date: today, amount: negate(owed), limit })],
            },
          ]
        : [],
      skipped,
    };
  },
};

export default bankFacts;
