/**
 * Questrade API client.
 *
 * Read-only calls to the JSON API the Questrade web portal uses, with the
 * page's own token.
 *
 * @module integrations/questrade/source/api
 */

import type { HttpClient } from '../../../core/httpClient';
import { parseJsonBody } from '../../../core/httpResponse';
import { extendReadCache, readOnce } from '../../../core/readCache';
import { SourceNoDataError } from '../../../core/sourceErrors';
import { debugLog } from '../../../core/utils';
import { SCOPES, waitForAuthorization } from './auth';
import type {
  QuestradeAccount,
  QuestradeActivity,
  QuestradeBalances,
  QuestradeEquityPoint,
  QuestradeMoney,
  QuestradeOrder,
  QuestradeRawAccount,
} from './types';

const BASE_URL = 'https://api.questrade.com';
const ACTIVITY_PAGE_SIZE = 100;
const ORDERS_LIMIT = 1000;

/** The session is missing or was rejected; nothing else will work either. */
export class QuestradeAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuestradeAuthError';
  }
}

interface ActivityPage {
  data?: QuestradeActivity[];
  metadata?: { nextLink?: string | null };
}

interface ActivityCacheState {
  nextPath: string | null;
  done: boolean;
  rows: QuestradeActivity[];
  /** Oldest date reached while every page so far stayed newest-first; null once out of order */
  reachedDate: string | null;
  ordered: boolean;
}

export interface QuestradeApi {
  [method: string]: unknown;
  checkConnection(): Promise<void>;
  getAccounts(): Promise<QuestradeAccount[]>;
  getAccountsSummary(): Promise<QuestradeAccount[]>;
  getBalance(accountId: string): Promise<{ currentBalance: number }>;
  getCash(accountId: string): Promise<QuestradeMoney[]>;
  getEquityHistory(accountId: string, fromDate: string, toDate: string): Promise<QuestradeEquityPoint[]>;
  getOrders(accountId: string, fromDate: string): Promise<QuestradeOrder[]>;
  getActivity(accountId: string, fromDate: string): Promise<QuestradeActivity[]>;
  getActivityDetails(transactionUrl: string): Promise<QuestradeActivity>;
  getPositions(accountId: string): Promise<Record<string, unknown>[]>;
}

/** The `data` list of a response; a body without one is an error, not "no data". */
function requireList<T>(body: { data?: T[] } | null, what: string): T[] {
  if (!Array.isArray(body?.data)) throw new SourceNoDataError(`Questrade returned no ${what} list`);
  return body.data;
}

/**
 * Create the Questrade API client.
 *
 * @param httpClient - Injected HTTP client
 * @returns API client
 */
export function createApi(httpClient: HttpClient): QuestradeApi {
  async function get<T>(path: string, scope: string): Promise<T> {
    const authorization = await waitForAuthorization(scope);
    if (!authorization) {
      throw new QuestradeAuthError('Questrade session not found. Please make sure you are logged in to Questrade.');
    }
    const response = await httpClient.request({
      method: 'GET',
      url: `${BASE_URL}${path}`,
      headers: { Authorization: authorization },
    });
    if (response.status === 401) {
      throw new QuestradeAuthError('Your Questrade session has expired. Please refresh the page.');
    }
    const endpoint = path.split('?')[0];
    if (response.status === 404 || response.status === 410) {
      throw new SourceNoDataError(`Questrade API error: status ${response.status} from ${endpoint}`);
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Questrade API error: status ${response.status} from ${endpoint}`);
    }
    return parseJsonBody<T>(response.responseText, `Questrade API ${endpoint}`);
  }

  function getAccounts(): Promise<QuestradeAccount[]> {
    return readOnce('questrade:accounts', async () => {
      const accounts = await get<QuestradeRawAccount[]>('/v2/brokerage-accounts', SCOPES.ACCOUNTS);
      // An unexpected body must not read as "every account was closed"
      if (!Array.isArray(accounts)) throw new Error('Questrade returned no account list');
      return accounts.map((account) => ({
        ...account,
        accountId: account.key,
        displayName: account.nickname || account.name || account.key,
      }));
    });
  }

  /**
   * Activity since a date, newest first.
   *
   * The API takes no start date or sort order, so pages are read until one
   * reaches past `fromDate`. That relies on newest-first order, which is
   * checked per page: a page in any other order is read on to the end.
   * Pages fetched during a sync are kept so later steps continue from `nextPath`.
   */
  async function getActivity(accountId: string, fromDate: string): Promise<QuestradeActivity[]> {
    const firstPath =
      `/v3/brokerage-accounts-transactions/${accountId}/transactions` +
      `?fields=AccountDetailType&fields=Action&fields=Symbol&fields=Quantity&fields=Price&limit=${ACTIVITY_PAGE_SIZE}`;

    const state = await extendReadCache<ActivityCacheState>(
      `questrade:activity:${accountId}`,
      () => ({ nextPath: firstPath, done: false, rows: [], reachedDate: null, ordered: true }),
      async (cached) => {
        while (!cached.done && (!cached.ordered || cached.reachedDate === null || cached.reachedDate >= fromDate)) {
          if (!cached.nextPath) {
            cached.done = true;
            break;
          }
          const page = await get<ActivityPage>(cached.nextPath, SCOPES.TRANSACTIONS);
          const rows = requireList(page, 'transaction');
          const dated = rows.filter((row) => row.transactionDate);
          if (dated.length < rows.length) {
            debugLog(`[Questrade] ${rows.length - dated.length} transaction(s) without a date skipped`);
          }
          cached.rows.push(...dated);
          const dates = dated.map((row) => row.transactionDate as string);
          const isPageNewestFirst = dates.every((date, i) => i === 0 || date <= dates[i - 1]);
          if (!isPageNewestFirst) cached.ordered = false;
          if (cached.ordered) {
            for (const date of dates) {
              if (cached.reachedDate === null || date < cached.reachedDate) cached.reachedDate = date;
            }
          }
          cached.nextPath = page.metadata?.nextLink || null;
          if (!cached.nextPath) cached.done = true;
        }
      },
    );

    return state.rows.filter((row) => (row.transactionDate as string) >= fromDate);
  }

  const getBalances = (accountId: string): Promise<QuestradeBalances> =>
    readOnce(`questrade:balances:${accountId}`, () =>
      get<QuestradeBalances>(
        `/v2/brokerage-accounts-balances/${accountId}/balances?timeOfDay=current`,
        SCOPES.BALANCES,
      ),
    );

  return {
    async checkConnection() {
      if (!(await waitForAuthorization(SCOPES.ACCOUNTS))) {
        throw new QuestradeAuthError('Not logged in to Questrade');
      }
    },

    getAccounts,
    getAccountsSummary: getAccounts,

    async getBalance(accountId) {
      const body = await getBalances(accountId);
      const amount = body?.totalEquity?.combined?.find((entry) => entry.currencyCode === 'CAD')?.amount;
      const currentBalance = Number(amount ?? NaN);
      if (!Number.isFinite(currentBalance)) {
        throw new SourceNoDataError('Questrade returned no CAD balance for the account');
      }
      return { currentBalance };
    },

    /** The cash of each currency on its own */
    async getCash(accountId) {
      const body = await getBalances(accountId);
      const lists = Object.entries(body?.cash ?? {}).filter(
        ([name, list]) => name !== 'combined' && Array.isArray(list),
      );
      if (lists.length !== 1) {
        debugLog('[Questrade] No cash by currency. Keys:', Object.keys(body ?? {}), Object.keys(body?.cash ?? {}));
        throw new SourceNoDataError('Questrade returned no cash by currency');
      }
      return lists[0][1] as QuestradeMoney[];
    },

    async getEquityHistory(accountId, fromDate, toDate) {
      const cached = await readOnce(
        `questrade:equity-history:${accountId}:${toDate}`,
        async () => ({
          fromDate,
          points: requireList(
            await get<{ data?: QuestradeEquityPoint[] }>(
              `/v2/brokerage-accounts-balances/${accountId}/historical-balance?granularity=1d&to=${toDate}&from=${fromDate}`,
              SCOPES.BALANCES,
            ),
            'balance history',
          ),
        }),
        (earlier) => earlier.fromDate <= fromDate,
      );
      return cached.fromDate === fromDate
        ? cached.points
        : cached.points.filter(({ date }) => !date || date.slice(0, 10) >= fromDate);
    },

    async getOrders(accountId, fromDate) {
      const cached = await readOnce(
        `questrade:orders:${accountId}`,
        async () => ({
          fromDate,
          rows: requireList(
            await get<{ data?: QuestradeOrder[] }>(
              `/v1/orders?from-date=${fromDate}T00:00:00.000Z&status-group=All&limit=${ORDERS_LIMIT}` +
                `&sort-by=-createdDateTime&account-uuid=${accountId}`,
              SCOPES.ORDERS,
            ),
            'order',
          ),
        }),
        (earlier) => earlier.fromDate <= fromDate,
      );
      return cached.rows;
    },

    getActivity,

    getActivityDetails: (transactionUrl) =>
      readOnce(`questrade:activity-detail:${transactionUrl}`, () =>
        get<QuestradeActivity>(transactionUrl, SCOPES.TRANSACTIONS),
      ),

    async getPositions(accountId) {
      return readOnce(`questrade:positions:${accountId}`, async () =>
        requireList(
          await get<{ data?: Record<string, unknown>[] }>(
            `/v1/positions?sort-by=%2BmarketValue&account-uuid=${accountId}`,
            SCOPES.POSITIONS,
          ),
          'position',
        ),
      );
    },
  };
}

export default { createApi };
