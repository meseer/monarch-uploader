/**
 * Rogers Bank API client
 *
 * Calls the Rogers Bank self-serve API with the credentials captured from the
 * bank page's own requests (see credentialCapture.ts). One login covers one
 * card account, whose plain account and customer IDs come from the captured
 * request paths.
 *
 * Requests go through the page's `fetch`, as the bank page's own requests do,
 * rather than the injected GM HTTP client: the API is called from the bank's
 * own origin, so the browser sends the same Origin the API expects.
 *
 * @module integrations/rogersbank/source/api
 */

import { debugLog } from '../../../core/utils';
import { parseJsonBody } from '../../../core/httpResponse';
import { readOnce } from '../../../core/readCache';
import { getRogersBankCredentials, checkRogersBankAuth, describeEndpoint, ROGERS_API_HOST } from './credentialCapture';
import { readAccountNameFromPage } from './accountName';
import type { RogersRawTransaction } from './transactions';

// ── Constants ───────────────────────────────────────────────

/**
 * Activity pages requested on a sync. Rogers' `offset` is a page count, not a
 * number to skip: the API returns everything from the newest activity up to
 * `offset × 50` activities. 20 is the API's maximum (1000 activities).
 */
const ACTIVITY_PAGES = 20;

/** The API never returns more than this many activities */
const MAX_ACTIVITIES = 1000;

// ── Types ───────────────────────────────────────────────────

/** The one account a Rogers Bank login covers */
export interface RogersAccountSummary extends Record<string, unknown> {
  accountId: string;
  displayName: string;
}

/** Account details: balance, credit limit and opening date in one call */
export interface RogersAccountDetails {
  /** Amount owed, as Rogers reports it (positive when there is a balance owing) */
  balance: number;
  creditLimit: number | null;
  /** YYYY-MM-DD, when Rogers reports it */
  openedDate: string | null;
}

/** Activities returned for a date range */
export interface RogersActivityResult {
  /** Newest first, as Rogers returns them */
  transactions: RogersRawTransaction[];
  totalCount: number;
  /** True when the API limit was reached, so older activities may be missing */
  truncated: boolean;
}

/** Rogers Bank API client */
export interface RogersBankApi {
  getAccountsSummary(): Promise<RogersAccountSummary[]>;
  checkConnection(): Promise<void>;
  getAccountDetails(accountId: string): Promise<RogersAccountDetails>;
  getBalance(accountId: string): Promise<{ currentBalance: number }>;
  getCreditLimit(accountId: string): Promise<number | null>;
  getTransactions(accountId: string, fromDate: string, toDate: string): Promise<RogersActivityResult>;
}

// ── Helpers ─────────────────────────────────────────────────

/**
 * The captured credentials, checked to be complete and to belong to the
 * requested account.
 * @throws When the page has not made an API request yet, or the captured
 *   session is for another account
 */
function requireCredentials(accountId?: string) {
  const creds = getRogersBankCredentials();
  if (
    !creds.authToken ||
    !creds.accountId ||
    !creds.customerId ||
    !creds.accountIdEncoded ||
    !creds.customerIdEncoded ||
    !creds.deviceId
  ) {
    throw new Error('Rogers Bank is not connected yet. Open your account page, or refresh it, and try again.');
  }
  if (accountId && accountId !== creds.accountId) {
    throw new Error('This Rogers Bank page is signed in to a different account. Refresh the page and try again.');
  }
  return creds;
}

/**
 * GET a Rogers Bank account-scoped API path.
 * @param path - Path below `/corebank/v1/account/{accountId}/customer/{customerId}`
 */
async function rogersGet<T>(accountId: string, path: string): Promise<T> {
  const creds = requireCredentials(accountId);
  const url = `https://${ROGERS_API_HOST}/corebank/v1/account/${creds.accountId}/customer/${creds.customerId}${path}`;
  const endpoint = describeEndpoint(url);
  debugLog('[rogersbank] GET', endpoint);

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      accept: 'application/json, text/plain, */*',
      accountid: creds.accountIdEncoded as string,
      authorization: creds.authToken as string,
      channel: '101',
      customerid: creds.customerIdEncoded as string,
      deviceid: creds.deviceId as string,
      isrefresh: 'false',
    },
  });

  if (response.status === 401 || response.status === 403) {
    throw new Error('Rogers Bank session expired. Refresh the page and sign in again.');
  }
  if (!response.ok) {
    throw new Error(`Rogers Bank API request failed: ${response.status} ${response.statusText}`);
  }
  return parseJsonBody<T>(await response.text(), `Rogers Bank API ${endpoint}`);
}

/** Parse a numeric API value; null when absent or not a number */
function parseAmount(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = parseFloat(String(value));
  return Number.isNaN(parsed) ? null : parsed;
}

// ── Factory ─────────────────────────────────────────────────

/**
 * Create the Rogers Bank API client. Takes no adapters: requests use the
 * page's fetch and the credentials held by credentialCapture.ts.
 */
export function createApi(): RogersBankApi {
  async function getAccountDetails(accountId: string): Promise<RogersAccountDetails> {
    const data = await rogersGet<{
      statusCode?: string;
      accountDetail?: {
        currentBalance?: { value?: unknown };
        creditLimit?: { value?: unknown };
        openedDate?: string;
      };
    }>(accountId, '/detail');

    if (data.statusCode !== '200') {
      throw new Error(`Rogers Bank API returned error status: ${data.statusCode}`);
    }

    const balance = parseAmount(data.accountDetail?.currentBalance?.value);
    if (balance === null) {
      throw new Error('Current balance not found in the Rogers Bank response');
    }

    const creditLimit = parseAmount(data.accountDetail?.creditLimit?.value);
    const openedDate = data.accountDetail?.openedDate || null;
    debugLog('[rogersbank] Account details:', { balance, creditLimit, openedDate });
    return { balance, creditLimit, openedDate };
  }

  /** The balance and the credit limit are in one response */
  const readAccountDetails = (accountId: string) =>
    readOnce(`rogersbank-details:${accountId}`, () => getAccountDetails(accountId));

  return {
    /** The account this login covers, named as the page shows it */
    async getAccountsSummary(): Promise<RogersAccountSummary[]> {
      const creds = requireCredentials();
      return [{ accountId: creds.accountId as string, displayName: readAccountNameFromPage() }];
    },

    /**
     * Connected once every credential has been captured from the page. No
     * request is made: a capture only happens from a request that succeeded.
     */
    async checkConnection(): Promise<void> {
      if (!checkRogersBankAuth().authenticated) {
        requireCredentials();
      }
    },

    getAccountDetails: readAccountDetails,

    async getBalance(accountId: string): Promise<{ currentBalance: number }> {
      const details = await readAccountDetails(accountId);
      return { currentBalance: details.balance };
    },

    async getCreditLimit(accountId: string): Promise<number | null> {
      const details = await readAccountDetails(accountId);
      return details.creditLimit;
    },

    async getTransactions(accountId: string, fromDate: string, toDate: string): Promise<RogersActivityResult> {
      const cached = await readOnce(
        `rogersbank-transactions:${accountId}:${toDate}`,
        async () => {
          const query = `?limit=0&offset=${ACTIVITY_PAGES}&fromDate=${fromDate}&toDate=${toDate}`;
          const data = await rogersGet<{
            activitySummary?: { totalCount?: number; activities?: RogersRawTransaction[] };
          }>(accountId, `/transactions${query}`);

          if (!data.activitySummary) {
            throw new Error('Invalid Rogers Bank response: missing activitySummary');
          }

          const totalCount = data.activitySummary.totalCount || 0;
          const transactions = data.activitySummary.activities || [];
          debugLog(`[rogersbank] ${transactions.length} activities returned (totalCount: ${totalCount})`);

          return {
            fromDate,
            result: { transactions, totalCount, truncated: totalCount >= MAX_ACTIVITIES },
          };
        },
        (earlier) => !earlier.result.truncated && earlier.fromDate <= fromDate,
      );

      if (cached.fromDate === fromDate) return cached.result;
      const transactions = cached.result.transactions.filter(({ date }) => !date || date >= fromDate);
      return { transactions, totalCount: transactions.length, truncated: false };
    },
  };
}

export default { createApi };
