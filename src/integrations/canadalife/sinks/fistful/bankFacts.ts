/**
 * Canada Life → Fistful: what the portal says about a plan and its activity
 *
 * @module integrations/canadalife/sinks/fistful/bankFacts
 */

import { formatDate, getTodayLocal, parseLocalDate } from '../../../../core/utils';
import {
  balanceToday,
  isMinus,
  negate,
  toDecimal,
  toWords,
  withIds,
  withoutGaps,
  type BankFactsReader,
  type RowWithoutId,
  type SkippedRow,
} from '../../../../services/fistfulUploads/bankFacts';
import type { CanadaLifeApi } from '../../source/api';
import { CanadaLifeTokenExpiredError } from '../../source/errors';
import type { CanadaLifeActivity } from '../../source/types';
import { generateDateChunks, isPendingActivity } from '../../source/activities';

/** When Canada Life does not say when the plan was opened */
const FIRST_MONTH = '2000-01';
const PLANS = /\b(rrsp|tfsa|dpsp|nreg|fhsa|resp|rrif|lira)\b/i;

/**
 * Money that comes in is invested at once, so one activity is two rows: the
 * contribution, and the fund that was bought with it.
 */
function readActivity(activity: CanadaLifeActivity): RowWithoutId[] | null {
  const amount = toDecimal(activity.Amount);
  const wording = toWords(activity.Activity);
  if (!activity.Date || !amount || !wording) return null;
  const date = activity.Date.includes('T')
    ? formatDate(new Date(activity.Date))
    : formatDate(parseLocalDate(activity.Date));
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

const findPlan = async (api: CanadaLifeApi, accountId: string) =>
  (await api.getAccounts()).find((account) => account.accountId === accountId);

const bankFacts: BankFactsReader<CanadaLifeApi> = {
  async describeAccount(api, accountId, displayName, known) {
    const plan = (await findPlan(api, accountId)) ?? known;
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
  },

  async read(api, accountId, from) {
    const enrolled = (await findPlan(api, accountId))?.EnrollmentDate?.slice(0, 10);
    const firstMonth = from ?? enrolled?.slice(0, 7) ?? FIRST_MONTH;
    // There is nothing before the plan was opened
    const start = [`${firstMonth}-01`, enrolled ?? ''].sort()[1];
    const skipped: SkippedRow[] = [];
    const rows: RowWithoutId[] = [];
    const chunks = generateDateChunks(start, getTodayLocal());
    let failed = 0;
    for (const chunk of chunks) {
      try {
        const { activities } = await api.loadActivityReport(accountId, chunk.start, chunk.end);
        for (const activity of activities) {
          const read = readActivity(activity);
          if (read) rows.push(...read);
          else {
            skipped.push(
              withoutGaps({
                date: activity.Date?.slice(0, 10),
                description: toWords(activity.Activity),
                reason: 'It has no date, amount or description.',
              }),
            );
          }
        }
      } catch (error) {
        failed += 1;
        if (error instanceof CanadaLifeTokenExpiredError || failed === chunks.length) throw error;
        // The next sync starts here again
        skipped.push({ date: chunk.start, reason: `${chunk.start} to ${chunk.end} could not be loaded.` });
      }
    }
    const { currentBalance } = await api.getBalance(accountId);
    return {
      from: firstMonth,
      complete: failed === 0,
      transactions: await withIds(rows),
      // Earlier days take one request each, and Monarch's history has them
      balances: balanceToday(toDecimal(currentBalance)),
      skipped,
    };
  },
};

export default bankFacts;
