/**
 * What PC Financial says about an account and its transactions
 *
 * @module integrations/pcfinancial/source/facts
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
  type RowWithoutId,
  type TransactionKind,
} from '../../../services/fistfulUploads/bankFacts';
import type { InvalidSourceTransaction } from '../../types';
import type { PcFinancialCurrentDetails, PendingTransactionsResult, PostedTransactionsResult } from './api';
import { extractUtcTimestamp, shiftDate, toSourceDate } from './transactionValidation';
import type { PcFinancialTransaction } from './types';

/** The day of a freshly posted purchase can be one off */
const DAY_OFFSETS = [0, -1, 1];

function findKind(tx: PcFinancialTransaction, isCard: boolean): TransactionKind {
  const words = [tx.transactionType, tx.description, tx.merchantName].filter(Boolean).join(' ').toUpperCase();
  if (/\bINTEREST\b/.test(words)) return 'interest';
  if (/\bFEE\b/.test(words)) return 'fee';
  if (/CASH ADVANCE|\bATM\b/.test(words)) return 'cash';
  // Only what was bought has a kind of shop
  if (tx.merchantCategoryCode) return tx.debitCredit === 'DEBIT' ? 'purchase' : 'refund';
  if (/\bPAYMENT\b/.test(words)) return isCard ? 'card_payment' : 'payment';
  if (!isCard) return 'transfer';
  return tx.debitCredit === 'DEBIT' ? 'purchase' : 'refund';
}

function readTransaction(tx: PcFinancialTransaction, status: 'pending' | 'posted', isCard: boolean): RowWithoutId {
  const value = toDecimal(tx.signedFinalAmount) ?? '0';
  const size = isMinus(value) ? negate(value) : value;
  const authorizedAt = extractUtcTimestamp(tx.authorizedTimestamp) ?? extractUtcTimestamp(tx.transactionTimestamp);
  const date = authorizedAt ? toSourceDate(authorizedAt) : tx.postedDate;
  const code = toWords(tx.authorizationCode);
  const name = toWords(tx.merchantName);
  const kind = findKind(tx, isCard);
  const categoryCode = toWords(tx.merchantCategoryCode);
  const categoryName = toWords(tx.merchantCategoryGroupLabel);
  const last4 = /(\d{4})$/.exec(String(tx.maskedCardNumber ?? ''))?.[1];
  return withoutGaps({
    id: status === 'posted' ? tx.transactionId : undefined,
    matchKeys: code
      ? DAY_OFFSETS.map((offset) => ['auth', code, shiftDate(date, offset), tx.debitCredit].join('|'))
      : undefined,
    status,
    date,
    settled: status === 'posted' ? tx.postedDate : undefined,
    kind,
    bankType: toWords(tx.transactionType),
    // The direction is in its own field, whatever the sign of the amount
    amount: { amount: tx.debitCredit === 'DEBIT' ? negate(size) : size, currency: 'CAD' },
    description: toWords(tx.description) ?? name ?? 'Transaction',
    party: name ? { name } : undefined,
    bankCategory: categoryCode || categoryName ? withoutGaps({ code: categoryCode, name: categoryName }) : undefined,
    card: last4 ? { last4 } : undefined,
    raw: tx,
  });
}

/** PC Financial's transactions in the shape that all institutions share */
export async function toFacts(
  posted: PostedTransactionsResult,
  pending: PendingTransactionsResult,
  { currentBalance, creditLimit, isCreditCard }: PcFinancialCurrentDetails,
  from: string,
): Promise<AccountFacts> {
  // One purchase can be in both lists while it is being posted
  const freshlyPosted = new Set(posted.unsettled.map(({ authorizationCode }) => authorizationCode));
  const waiting = [
    ...posted.unsettled,
    ...pending.transactions.filter(({ authorizationCode }) => !freshlyPosted.has(authorizationCode)),
  ];
  const balance = toDecimal(currentBalance);
  return {
    from,
    complete: true,
    transactions: await withIds([
      ...posted.transactions.map((tx) => readTransaction(tx, 'posted', isCreditCard)),
      ...waiting.map((tx) => readTransaction(tx, 'pending', isCreditCard)),
    ]),
    balances: balanceToday(balance && isCreditCard ? negate(balance) : balance, toDecimal(creditLimit)),
    skipped: [...posted.invalid, ...pending.invalid].map(({ date, description, reasons }: InvalidSourceTransaction) =>
      withoutGaps({ date, description: toWords(description), reason: toWords(reasons.join('. ')) ?? 'Unreadable.' }),
    ),
  };
}
