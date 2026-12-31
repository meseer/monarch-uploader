/**
 * Canada Life as a source: loads a plan once for all sinks
 *
 * @module integrations/canadalife/source/accountSource
 */

import { debugLog, getTodayLocal } from '../../../core/utils';
import { hold, type AccountSource } from '../../accountSource';
import { cutActivities, isPendingActivity, loadActivities } from './activities';
import type { CanadaLifeApi } from './api';
import { lastBusinessDay, loadBalanceHistory } from './balanceHistory';
import { CanadaLifeTokenExpiredError } from './errors';
import { describePlan, toFacts } from './facts';
import { buildMissingAccountsPrompt } from './missingAccounts';
import type { ActivityReport, CanadaLifeAccount } from './types';

async function findPlan(api: CanadaLifeApi, accountId: string): Promise<CanadaLifeAccount | undefined> {
  return (await api.getAccounts()).find((account) => account.accountId === accountId);
}

/** The day the plan was opened, or null when Canada Life does not say. */
const getEnrollmentDate = async (api: CanadaLifeApi, accountId: string): Promise<string | null> =>
  (await findPlan(api, accountId))?.EnrollmentDate?.slice(0, 10) || null;

/** `from`, or the day the plan was opened when that is later: there is nothing before it. */
async function clampToEnrollment(api: CanadaLifeApi, accountId: string, from: string): Promise<string> {
  const enrollmentDate = await getEnrollmentDate(api, accountId);
  return enrollmentDate && enrollmentDate > from ? enrollmentDate : from;
}

/** Throw what went wrong if every other request would fail as well: the user cancelled, or is signed out */
function throwIfOver(part: () => unknown, signal?: AbortSignal): void {
  try {
    part();
  } catch (error) {
    if (signal?.aborted || error instanceof CanadaLifeTokenExpiredError) throw error;
  }
}

const source: AccountSource<CanadaLifeApi> = {
  open(api, { accountId, displayName, known }) {
    // One day can be all three: today's balance, the last of the history, and all there is to load
    const days = new Map<string, Promise<ActivityReport>>();
    const loadDay = (day: string, signal?: AbortSignal): Promise<ActivityReport> => {
      const loading = days.get(day);
      if (loading !== undefined) return loading;
      const report = api.loadActivityReport(accountId, day, day, signal).catch((error: unknown) => {
        // A failed day is worth another try
        days.delete(day);
        throw error;
      });
      days.set(day, report);
      return report;
    };

    return {
      describe: async () => describePlan((await findPlan(api, accountId)) ?? known, accountId, displayName),

      async load(start, callbacks) {
        const parts = await hold(async () =>
          loadActivities(
            (from, to, signal) =>
              from === to ? loadDay(from, signal) : api.loadActivityReport(accountId, from, to, signal),
            await clampToEnrollment(api, accountId, start),
            getTodayLocal(),
            callbacks,
          ),
        );
        const today = await hold(async () => {
          throwIfOver(parts, callbacks.signal);
          return loadDay(lastBusinessDay(getTodayLocal()), callbacks.signal);
        });
        return {
          rows(from) {
            const { activities, missing } = cutActivities(parts(), from);
            return {
              settled: activities.filter((activity) => !isPendingActivity(activity)),
              pending: activities.filter(isPendingActivity),
              metadata: {},
              invalid: missing.map(({ start: first, end, reason }) => ({
                date: first,
                description: `Activities from ${first} to ${end}`,
                reasons: [reason],
              })),
            };
          },
          balance: () => today().closingBalance,
          balanceHistory: async (from, { onProgress, signal }) =>
            loadBalanceHistory(loadDay, await clampToEnrollment(api, accountId, from), getTodayLocal(), {
              signal,
              onProgress: (current, total) => onProgress(`Loading balances (${current}/${total})...`),
            }),
          toFacts: async (from) => toFacts(cutActivities(parts(), from), today().closingBalance, from.slice(0, 7)),
        };
      },
    };
  },

  async suggestStartDate(api, accountId) {
    try {
      const date = await getEnrollmentDate(api, accountId);
      return date ? { date, description: 'Plan enrollment date' } : null;
    } catch (error) {
      debugLog('[Canada Life] Could not read the enrollment date:', (error as Error).message);
      return null;
    }
  },

  async describeMissingAccounts(api, listed) {
    return buildMissingAccountsPrompt(await api.getSponsorInfo(), listed as unknown as CanadaLifeAccount[]);
  },
};

export default source;
