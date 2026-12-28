/**
 * Neo Financial → Fistful: what the bank says about an account and its transactions
 *
 * @module integrations/neo/sinks/fistful/bankFacts
 */

import { formatDate, getTodayLocal } from '../../../../core/utils';
import {
  balanceToday,
  negate,
  toDecimal,
  toWords,
  withIds,
  withoutGaps,
  type BankFactsReader,
  type RowWithoutId,
  type TransactionKind,
} from '../../../../services/fistfulUploads/bankFacts';
import type { NeoApiClient, NeoTransaction } from '../../source/api';

/** Neo does not say when an account was opened. It started in 2019. */
const FIRST_MONTH = '2019-01';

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

const bankFacts: BankFactsReader<NeoApiClient> = {
  async describeAccount(_api, accountId, displayName, known) {
    const types = { credit_card: 'credit_card', checking: 'chequing', savings: 'savings' } as const;
    return withoutGaps({
      institution: 'neo',
      number: accountId,
      name: displayName,
      type: types[known?.accountSubtype as keyof typeof types] ?? 'other',
      bankType: toWords(known?.category),
      currency: 'CAD',
      last4: /\((\w{4})\)$/.exec(displayName)?.[1],
    });
  },

  async read(api, accountId, from) {
    const firstMonth = from ?? FIRST_MONTH;
    const [transactions, { currentBalance }, creditLimit] = await Promise.all([
      api.getTransactions(accountId, `${firstMonth}-01`, getTodayLocal()),
      api.getBalance(accountId),
      api.getCreditLimit(accountId),
    ]);
    const isCard = creditLimit !== null;
    const balance = toDecimal(currentBalance);
    return {
      from: firstMonth,
      complete: true,
      transactions: await withIds(
        // Neo keeps what was declined, and what may still be. The uploader takes neither to Monarch
        transactions.filter(({ status }) => status === 'CONFIRMED').map((tx) => readTransaction(tx, isCard)),
      ),
      balances: balanceToday(balance && isCard ? negate(balance) : balance, toDecimal(creditLimit)),
      skipped: [],
    };
  },
};

export default bankFacts;
