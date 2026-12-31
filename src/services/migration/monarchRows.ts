/**
 * Monarch Rows
 * One transaction of Monarch, with everything the user made of it there
 */

import type { HistoryTransaction } from '../../api/monarchHistory';
import { hasPendingTag, withoutMarkerTags } from '../../core/markerTags';
import { getTodayLocal } from '../../core/utils';
import {
  isMinus,
  toDecimal,
  toWords,
  withoutGaps,
  type BankAccount,
  type BankTransaction,
  type Carried,
  type SkippedRow,
  type TransactionKind,
} from '../../integrations/accountFacts';
import { readMoney } from './monarchMoney';

const MOST_NOTES = 20_000;
const MOST_TAGS = 100;
const COLOR = /^#[0-9a-f]{6}$/;
/** One that still has the tag after this long was forgotten */
const MOST_DAYS_PENDING = 60;

const orNothing = <T>(list: T[]): T[] | undefined => (list.length > 0 ? list : undefined);

function toKind(type: string | undefined, isSpent: boolean): TransactionKind {
  if (type === 'transfer') return 'transfer';
  if (type !== 'expense') return 'other';
  return isSpent ? 'purchase' : 'refund';
}

const TYPES = ['income', 'expense', 'transfer'] as const;

function toCategory(category: HistoryTransaction['category']): Carried['category'] {
  const name = toWords(category?.name);
  if (!category || !name) return undefined;
  const type = TYPES.find((one) => one === category.group?.type);
  return withoutGaps({
    id: category.id,
    name,
    group: toWords(category.group?.name),
    type,
    icon: toWords(category.icon),
  });
}

const toTags = (tags: HistoryTransaction['tags']): Carried['tags'] =>
  orNothing(
    withoutMarkerTags(tags ?? [])
      .slice(0, MOST_TAGS)
      .flatMap(({ id, name, color }) => {
        const words = toWords(name);
        const shade = color?.toLowerCase();
        return words ? [{ id, name: words, ...(shade && COLOR.test(shade) ? { color: shade } : {}) }] : [];
      }),
  );

/** What this script uploads as pending has a tag for that. Monarch itself takes it for posted. */
function isPending({ pending, tags, date }: HistoryTransaction): boolean {
  if (pending) return true;
  return hasPendingTag(tags ?? []) && Date.parse(getTodayLocal()) - Date.parse(date) <= MOST_DAYS_PENDING * 86_400_000;
}

/** @returns The row, or why it can't be read. A row can come with a remark about what is missing in it. */
export function toMonarchRow(
  transaction: HistoryTransaction,
  account: Pick<BankAccount, 'type'> & { currency: string },
): { row?: BankTransaction; skipped?: SkippedRow } {
  const { id, date, category, merchant, attachments, goal, savingsGoalEvent, ownedByUser } = transaction;
  const amount = toDecimal(transaction.amount);
  const party = toWords(merchant?.name);
  const description =
    toWords(transaction.plaidName) ?? toWords(transaction.dataProviderDescription) ?? party ?? 'Transaction';
  if (!amount || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { skipped: { description, reason: 'It has no date or amount.' } };
  }
  const { kind, ...money } = readMoney(transaction, amount, description, account);
  const notes = transaction.notes?.trim() ?? '';
  const files = attachments?.length ?? 0;
  const carried: Carried = withoutGaps({
    from: 'monarch' as const,
    category: toCategory(category),
    tags: toTags(transaction.tags),
    notes: notes.slice(0, MOST_NOTES) || undefined,
    hidden: transaction.hideFromReports || transaction.hiddenByAccount ? (true as const) : undefined,
    needsReview: transaction.needsReview ? (true as const) : undefined,
    recurring: transaction.isRecurring ? (true as const) : undefined,
    goal: toWords(goal?.name ?? savingsGoalEvent?.goal?.name),
    member: transaction.ownershipOverriddenAt ? toWords(ownedByUser?.displayName) : undefined,
    partOf: transaction.isSplitTransaction ? transaction.originalTransaction?.id : undefined,
    attachments: files > 0 ? files : undefined,
  });
  return {
    row: {
      id,
      idFrom: 'bank',
      status: isPending(transaction) ? 'pending' : 'posted',
      date,
      kind: kind ?? toKind(category?.group?.type, isMinus(amount)),
      ...money,
      description,
      ...(party ? { party: { name: party } } : {}),
      carried,
    },
    ...(notes.length > MOST_NOTES
      ? { skipped: { date, description, reason: 'Its notes are too long. The rest of them stays in Monarch.' } }
      : {}),
  };
}
