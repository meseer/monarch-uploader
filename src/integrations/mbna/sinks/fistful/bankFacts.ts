/**
 * MBNA → Fistful: what the bank says about the card and its transactions
 *
 * @module integrations/mbna/sinks/fistful/bankFacts
 */

import {
  balanceToday,
  isMinus,
  negate,
  toDecimal,
  toWords,
  withIds,
  withoutGaps,
  type Balances,
  type BankFactsReader,
  type RowWithoutId,
  type SkippedRow,
  type TransactionKind,
} from '../../../../services/fistfulUploads/bankFacts';
import type { MbnaApiClient, MbnaTransactionResult } from '../../source/api';
import type { MbnaRawTransaction } from '../../source/balanceReconstruction';
import { extractMbnaCardholder } from '../../source/cardholderExtractor';

/** What follows the asterisk differs between the pending and the posted version */
const getShop = (description: string): string => description.split('*')[0].trim() || description;

function findKind(description: string, amount: string): TransactionKind {
  if (/^PAYMENT\b/i.test(description)) return 'card_payment';
  if (/\bINTEREST\b/i.test(description)) return 'interest';
  if (/\bFEE\b/i.test(description)) return 'fee';
  return isMinus(amount) ? 'purchase' : 'refund';
}

function readTransaction(tx: MbnaRawTransaction, status: 'pending' | 'posted'): RowWithoutId | null {
  const charged = toDecimal(tx.amount);
  const description = toWords(tx.description);
  const date = tx.transactionDate || tx.postingDate;
  if (!date || !charged || !description) return null;
  // MBNA says what was charged, so a purchase is positive there
  const amount = negate(charged);
  const shop = getShop(description);
  const kind = findKind(description, amount);
  const { name: holderName, cardLast4 = null } = extractMbnaCardholder(tx as Record<string, unknown>) ?? {
    name: undefined,
  };
  const holder = toWords(holderName);
  return withoutGaps({
    id: status === 'posted' ? tx.referenceNumber : undefined,
    matchKeys: [[date, shop, charged, tx.endingIn ?? ''].join('|')],
    status,
    date,
    settled: status === 'posted' ? tx.postingDate || undefined : undefined,
    kind,
    amount: { amount, currency: 'CAD' },
    description,
    party: kind === 'purchase' || kind === 'refund' ? { name: shop } : undefined,
    card: holder || cardLast4 ? withoutGaps({ holder, last4: cardLast4 ?? undefined }) : undefined,
    raw: tx,
  });
}

/** MBNA only says what was owed on the days that statements closed */
const readStatementBalances = ({ statements }: MbnaTransactionResult): Balances[] =>
  statements.flatMap(({ closingDate, statementBalance, raw }) => {
    const owed = toDecimal(statementBalance);
    if (!owed) return [];
    return [
      {
        what: 'balances' as const,
        period: closingDate,
        currency: 'CAD',
        points: [withoutGaps({ date: closingDate, amount: negate(owed), limit: toDecimal(raw?.creditLimit) })],
      },
    ];
  });

const bankFacts: BankFactsReader<MbnaApiClient> = {
  async describeAccount(_api, accountId, displayName, known) {
    const endingIn = toWords(known?.endingIn);
    return withoutGaps({
      institution: 'mbna',
      number: accountId,
      name: toWords(known?.cardName) ?? displayName,
      type: 'credit_card' as const,
      currency: 'CAD',
      last4: endingIn && /^\w{1,4}$/.test(endingIn) ? endingIn : undefined,
    });
  },

  async read(api, accountId, from) {
    const result = await api.getTransactions(accountId, from ? `${from}-01` : '');
    const skipped: SkippedRow[] = [];
    const rows = [
      ...result.allSettled.map((tx) => [tx, 'posted'] as const),
      ...result.allPending.map((tx) => [tx, 'pending'] as const),
    ].flatMap(([tx, status]) => {
      const row = readTransaction(tx, status);
      if (row) return [row];
      skipped.push(
        withoutGaps({
          date: tx.transactionDate || tx.postingDate || undefined,
          description: toWords(tx.description),
          reason: 'It has no date, amount or description.',
        }),
      );
      return [];
    });
    const { currentBalance, creditLimit } = await api.getBalance(accountId);
    const owed = toDecimal(currentBalance);
    const today = balanceToday(owed && negate(owed), toDecimal(creditLimit));
    const earliest = rows.map(({ date }) => date).sort()[0];
    return {
      from: from ?? (earliest ?? today[0]?.period ?? new Date().toISOString()).slice(0, 7),
      complete: result.complete,
      transactions: await withIds(rows),
      balances: [...readStatementBalances(result).filter(({ period }) => period !== today[0]?.period), ...today],
      skipped,
    };
  },
};

export default bankFacts;
