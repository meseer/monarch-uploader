/**
 * What the portal says about a plan and its activity
 *
 * @module integrations/canadalife/source/facts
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
  type BankAccount,
  type RowWithoutId,
  type SkippedRow,
} from '../../../services/fistfulUploads/bankFacts';
import { isPendingActivity, toActivityDay, type CutActivities } from './activities';
import type { CanadaLifeAccount, CanadaLifeActivity } from './types';

const PLANS = /\b(rrsp|tfsa|dpsp|nreg|fhsa|resp|rrif|lira)\b/i;

/**
 * Money that comes in is invested at once, so one activity is two rows: the
 * contribution, and the fund that was bought with it.
 */
function readActivity(activity: CanadaLifeActivity): RowWithoutId[] | null {
  const amount = toDecimal(activity.Amount);
  const wording = toWords(activity.Activity);
  if (!activity.Date || !amount || !wording) return null;
  const date = toActivityDay(activity);
  const isPending = isPendingActivity(activity);
  const fund = toWords(activity.InvestmentVehicleAndAccountLongName);
  const units = toDecimal(activity.Units);
  const price = toDecimal(activity.InterestRateOrUnitPrice);
  const isOut = isMinus(amount);
  const signed = units && units !== '0' && isMinus(units) !== isOut ? negate(units) : units;
  const row = {
    date,
    bankType: wording,
    // What the pending and the invested version have in common
    description: wording.replace(/\s+- awaiting investment$/, ''),
    raw: activity,
  };
  const securities = fund
    ? [
        withoutGaps({
          security: { type: 'fund' as const, name: fund },
          quantity: isPending || signed === '0' ? undefined : signed,
          price: !isPending && price && price !== '0' ? { amount: price, currency: 'CAD' } : undefined,
        }),
      ]
    : undefined;
  if (/^You switched/i.test(wording)) {
    return [withoutGaps({ ...row, status: 'posted' as const, kind: 'conversion' as const, securities })];
  }
  const paid = {
    ...row,
    status: isPending ? ('pending' as const) : ('posted' as const),
    kind: 'transfer' as const,
    amount: { amount, currency: 'CAD' },
    matchKeys: [[date, amount, fund ?? ''].join('|')],
  };
  if (isPending) return [paid];
  return [
    paid,
    withoutGaps({
      ...row,
      status: 'posted' as const,
      kind: isOut ? ('sell' as const) : ('buy' as const),
      amount: { amount: negate(amount), currency: 'CAD' },
      securities,
    }),
  ];
}

export function describePlan(
  plan: Partial<CanadaLifeAccount> | undefined,
  accountId: string,
  displayName: string,
): BankAccount {
  const longName = toWords(plan?.LongNameEnglish);
  const kind = PLANS.exec([plan?.EnglishShortName, longName].filter(Boolean).join(' '))?.[1].toLowerCase();
  return withoutGaps({
    institution: 'canadalife',
    number: accountId,
    name: toWords(plan?.EnglishShortName) ?? displayName,
    type: 'investment' as const,
    bankType: longName,
    plan: kind && `group_${kind}`,
    currency: 'CAD',
    opened: toWords(plan?.EnrollmentDate)?.slice(0, 10),
  });
}

export async function toFacts(
  { activities, missing }: CutActivities,
  currentBalance: number,
  from: string,
): Promise<AccountFacts> {
  // The next sync starts at the first of these again
  const skipped: SkippedRow[] = missing.map(({ start, end }) => ({
    date: start,
    reason: `${start} to ${end} could not be loaded.`,
  }));
  const rows = activities.flatMap((activity) => {
    const read = readActivity(activity);
    if (!read) {
      skipped.push(
        withoutGaps({
          date: activity.Date?.slice(0, 10),
          description: toWords(activity.Activity),
          reason: 'It has no date, amount or description.',
        }),
      );
    }
    return read ?? [];
  });
  return {
    from,
    complete: missing.length === 0,
    transactions: await withIds(rows),
    // Earlier days take one request each, and Monarch's history has them
    balances: balanceToday(toDecimal(currentBalance)),
    skipped,
  };
}
