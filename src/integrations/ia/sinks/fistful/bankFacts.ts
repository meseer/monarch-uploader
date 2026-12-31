/**
 * iA Financial Group → Fistful: what the portal says about a plan and its transactions
 *
 * @module integrations/ia/sinks/fistful/bankFacts
 */

import {
  balanceToday,
  isMinus,
  negate,
  toDecimal,
  toWords,
  withIds,
  withoutGaps,
  type BankFactsReader,
  type Decimal,
  type RowWithoutId,
  type SkippedRow,
  type TransactionKind,
} from '../../../../services/fistfulUploads/bankFacts';
import type { IaApiClient } from '../../source/api';
import type { IaTransactionRow } from '../../source/types';
import { classifyRow, type RowKind } from '../../source/rowClassifier';

/** When the portal has no years to choose from */
const FIRST_MONTH = '2000-01';

const KINDS: Record<RowKind, TransactionKind> = {
  'transfer-in': 'transfer',
  'transfer-out': 'transfer',
  buy: 'buy',
  sell: 'sell',
  fee: 'fee',
};

const absolute = (amount: Decimal): Decimal => (isMinus(amount) ? negate(amount) : amount);

/** @returns why it can't be read, when it can't */
function readRow(row: IaTransactionRow): RowWithoutId | string {
  const type = classifyRow(row);
  if ('skip' in type) return type.skip;
  const amount = absolute(toDecimal(row.amount) ?? '0');
  const units = absolute(toDecimal(row.units) ?? '0');
  const price = toDecimal(row.unitValue);
  const fund = toWords(row.option);
  return withoutGaps({
    status: 'posted' as const,
    date: row.date,
    kind: KINDS[type.kind],
    bankType: toWords(row.typeLabel),
    amount: { amount: type.sign < 0 ? negate(amount) : amount, currency: 'CAD' },
    description: toWords(row.typeLabel) ?? fund ?? 'Transaction',
    securities:
      fund && (type.kind === 'buy' || type.kind === 'sell')
        ? [
            withoutGaps({
              security: { type: 'fund' as const, name: fund },
              quantity: type.kind === 'sell' ? negate(units) : units,
              price: price ? { amount: price, currency: 'CAD' } : undefined,
            }),
          ]
        : undefined,
    raw: row,
  });
}

const bankFacts: BankFactsReader<IaApiClient> = {
  async describeAccount(_api, accountId, displayName, known) {
    const label = toWords(known?.contractLabel);
    return withoutGaps({
      institution: 'ia',
      number: accountId,
      name: displayName,
      type: 'investment' as const,
      bankType: [label, toWords(known?.subLabel)].filter(Boolean).join(', ') || undefined,
      plan: label && /^(rrsp|tfsa)$/i.test(label) ? `group_${label.toLowerCase()}` : undefined,
      currency: 'CAD',
    });
  },

  async read(api, accountId, from) {
    const firstMonth = from ?? (await api.getEarliestAvailableDate(accountId))?.slice(0, 7) ?? FIRST_MONTH;
    const [{ rows, invalid }, { currentBalance }] = await Promise.all([
      api.getTransactions(accountId, `${firstMonth}-01`),
      api.getBalance(accountId),
    ]);
    const skipped: SkippedRow[] = invalid.map(({ date, description, reasons }) =>
      withoutGaps({ date, description: toWords(description), reason: toWords(reasons.join('. ')) ?? 'Unreadable.' }),
    );
    const read = rows.flatMap((row) => {
      const one = readRow(row);
      if (typeof one !== 'string') return [one];
      skipped.push(withoutGaps({ date: row.date, description: toWords(row.typeLabel), reason: `${one}.` }));
      return [];
    });
    return {
      from: firstMonth,
      complete: true,
      transactions: await withIds(read),
      balances: balanceToday(toDecimal(currentBalance)),
      skipped,
    };
  },
};

export default bankFacts;
