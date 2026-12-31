/**
 * What Neo says about an account and its transactions
 *
 * @module integrations/neo/source/facts
 */

import { formatDate } from '../../../core/utils';
import {
  balanceToday,
  negate,
  toDecimal,
  toWords,
  withIds,
  withoutGaps,
  type AccountFacts,
  type RowWithoutId,
  type TransactionKind,
} from '../../../services/fistfulUploads/bankFacts';
import type { NeoTransaction } from './types';

/** Exact, unlike a division */
const fromCents = (cents: number): string => {
  const digits = String(Math.abs(Math.round(cents))).padStart(3, '0');
  return toDecimal(`${digits.slice(0, -2)}.${digits.slice(-2)}`) as string;
};

function findKind({ description, type }: NeoTransaction, isCard: boolean): TransactionKind {
  if (/\binterest\b/i.test(description)) return 'interest';
  if (/\bcash ?back\b|\breward/i.test(description)) return 'reward';
  if (/\bfee\b/i.test(description)) return 'fee';
  if (/\bpayment\b/i.test(description)) return isCard ? 'card_payment' : 'payment';
  if (/\btransfer\b|\bdeposit\b|\bwithdrawal\b/i.test(description)) return 'transfer';
  if (type === 'DEBIT') return 'purchase';
  return isCard ? 'refund' : 'transfer';
}

function readTransaction(tx: NeoTransaction, isCard: boolean): RowWithoutId {
  const happened = tx.authorizationProcessedAt || (tx.completedAt as string);
  const size = fromCents(tx.amountCents);
  return withoutGaps({
    id: tx.id,
    status: 'posted' as const,
    date: formatDate(new Date(happened)),
    settled: tx.completedAt ? formatDate(new Date(tx.completedAt)) : undefined,
    kind: findKind(tx, isCard),
    amount: { amount: tx.type === 'DEBIT' ? negate(size) : size, currency: 'CAD' },
    description: toWords(tx.description) ?? 'Transaction',
    raw: tx,
  });
}

/** Neo's transactions in the shape that all institutions share */
export async function toFacts(
  transactions: NeoTransaction[],
  { currentBalance, creditLimit }: { currentBalance: number; creditLimit: number | null },
  from: string,
): Promise<AccountFacts> {
  const isCard = creditLimit !== null;
  const balance = toDecimal(currentBalance);
  return {
    from,
    complete: true,
    transactions: await withIds(transactions.map((tx) => readTransaction(tx, isCard))),
    balances: balanceToday(balance && isCard ? negate(balance) : balance, toDecimal(creditLimit)),
    skipped: [],
  };
}
