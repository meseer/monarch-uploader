/**
 * Canada Life API client.
 *
 * @module integrations/canadalife/source/api
 */

import { readOnce } from '../../../core/readCache';
import { debugLog, getTodayLocal } from '../../../core/utils';
import type { IntegrationApi } from '../../types';
import { fetchAccounts, fetchSponsorInfo } from './accounts';
import { loadActivityReport } from './activityReports';
import { lastBusinessDay, loadBalanceHistory } from './balanceHistory';
import type { CanadaLifeAccount, SponsorInfo } from './types';

/** The portal's backend session can take a few seconds to be ready after login */
const CONNECTION_RETRY_DELAYS_MS = [2000, 4000, 8000];

export interface CanadaLifeApi extends IntegrationApi {
  getAccounts(): Promise<CanadaLifeAccount[]>;
  /** Plans of the current sponsor, always read again; empty when it has none */
  getAccountsSummary(): Promise<CanadaLifeAccount[]>;
  getBalance(accountId: string): Promise<{ currentBalance: number }>;
  /** Throws when signed out */
  checkConnection(): Promise<void>;
  /** The sponsor the last account list came from */
  getSponsorInfo(): Promise<SponsorInfo>;
  loadActivityReport: typeof loadActivityReport;
  loadBalanceHistory: typeof loadBalanceHistory;
}

/** Create the Canada Life API client. */
export function createApi(): CanadaLifeApi {
  let sponsor: SponsorInfo | null = null;
  let accounts: CanadaLifeAccount[] | null = null;

  const getAccountsSummary = async () => {
    // The sponsor can be switched in the page, so it is never reused here
    sponsor = await fetchSponsorInfo();
    accounts = await fetchAccounts(sponsor);
    return accounts;
  };

  const readActivityReport: typeof loadActivityReport = (agreementId, startDate, endDate, signal) =>
    readOnce(`canadalife:report:${agreementId}:${startDate}:${endDate}`, () =>
      loadActivityReport(agreementId, startDate, endDate, signal),
    );

  return {
    getAccountsSummary,
    getAccounts: async () => accounts ?? getAccountsSummary(),
    getSponsorInfo: async () => sponsor ?? fetchSponsorInfo(),

    async checkConnection() {
      for (const delay of CONNECTION_RETRY_DELAYS_MS) {
        try {
          await fetchSponsorInfo();
          return;
        } catch (error) {
          debugLog(`[Canada Life] Session not ready, checking again in ${delay} ms:`, (error as Error).message);
          await new Promise((resolve) => {
            setTimeout(resolve, delay);
          });
        }
      }
      await fetchSponsorInfo();
    },

    async getBalance(accountId) {
      const day = lastBusinessDay(getTodayLocal());
      const report = await readActivityReport(accountId, day, day);
      return { currentBalance: report.closingBalance };
    },

    loadActivityReport: readActivityReport,
    loadBalanceHistory,
  };
}

export default { createApi };
