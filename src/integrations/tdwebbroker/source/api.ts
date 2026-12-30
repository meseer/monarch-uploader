/**
 * TD WebBroker REST client.
 *
 * WebBroker is an Angular SPA backed by JSON endpoints under
 * `/waw/brk/wb/services/rest`. The session lives in HttpOnly cookies that
 * the browser sends by itself: no token is read, captured or stored
 * (ADR-010), and none of the page's custom headers (correlation id, XSRF
 * token, consumer name) is required. Only read endpoints are called; the
 * order endpoints that place, change or cancel orders are never used.
 *
 * Accounts are keyed by their printed number. The opaque id the endpoints
 * take is resolved from the account list and held in memory.
 *
 * @module integrations/tdwebbroker/source/api
 */

import type { HttpClient, HttpResponse } from '../../../core/httpClient';
import { parseJsonBody } from '../../../core/httpResponse';
import { readOnce } from '../../../core/readCache';
import { debugLog } from '../../../core/utils';
import { normalizeAccounts } from './accounts';
import { tdDate, toTdTimestamp } from './dates';
import type {
  TdAccount,
  TdActivityRecord,
  TdActivityResponse,
  TdBalanceTrendPoint,
  TdChartResponse,
  TdDetailsResponse,
  TdFxEntry,
  TdOpenOrder,
  TdOrdersResponse,
  TdPositionsResponse,
} from './types';

export const TD_ORIGIN = 'https://webbroker.td.com';
const REST_ROOT = `${TD_ORIGIN}/waw/brk/wb/services/rest`;
const SESSION_MESSAGE = 'Not signed in to TD WebBroker. Sign in, then try again.';
/** Guard against a restart token that never runs out. */
const MAX_ACTIVITY_PAGES = 50;

/** Current balances of one account, in its own currency. */
export interface TdBalanceSnapshot {
  currency: string;
  totalMarketValue: number;
  /** Null when TD did not say */
  cashBalance: number | null;
  securityMarketValue: number;
  asOf: string | null;
}

/** Balance for Monarch: in CAD, converted at TD's rate for USD accounts. */
export interface TdBalance {
  currentBalance: number;
  currency: 'CAD';
  nativeBalance: number;
  nativeCurrency: string;
  fxRate: number;
}

/** Positions of one account, plus its cash. */
export interface TdPositionsSnapshot {
  currency: string;
  records: Record<string, unknown>[];
  /** False when TD sent no list, which is not the same as an empty one */
  isListed: boolean;
  cashBalance: number | null;
}

/** Balance trend of the performance chart. */
export interface TdBalanceTrend {
  currency: string;
  startDate: string | null;
  points: TdBalanceTrendPoint[];
}

export interface TdApiClient {
  /** Cheap session check (one request); throws when signed out. */
  checkConnection(): Promise<void>;
  getAccountsSummary(): Promise<TdAccount[]>;
  getAccount(accountId: string): Promise<TdAccount>;
  getBalanceSnapshot(accountId: string): Promise<TdBalanceSnapshot>;
  /** Current total value in CAD (USD accounts converted at TD's USD→CAD rate) */
  getBalance(accountId: string): Promise<TdBalance>;
  getFxRate(from: string, to: string): Promise<number>;
  getPositions(accountId: string): Promise<TdPositionsSnapshot>;
  searchActivity(accountId: string, range?: { startDate: string; endDate: string }): Promise<TdActivityRecord[]>;
  getOpenOrders(accountId: string): Promise<TdOpenOrder[]>;
  getHistoricalOrders?(accountId: string): Promise<TdOpenOrder[]>;
  getBalanceTrend(accountId: string): Promise<TdBalanceTrend>;
}

/** A finite number, or null. */
function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Find a rate in the body of `/v1/fx/rates`: arrays of
 * `{ pair: { from, to }, rate }` grouped under a source key.
 *
 * @param body - Parsed response
 * @param from - Source currency
 * @param to - Target currency
 * @returns The rate, or null when absent
 */
export function pickFxRate(body: unknown, from: string, to: string): number | null {
  if (!body || typeof body !== 'object') return null;
  for (const group of Object.values(body as Record<string, unknown>)) {
    if (!Array.isArray(group)) continue;
    for (const entry of group as TdFxEntry[]) {
      const pairFrom = entry?.pair?.from ?? entry?.from;
      const pairTo = entry?.pair?.to ?? entry?.to;
      const rate = num(entry?.rate);
      if (pairFrom === from && pairTo === to && rate !== null && rate > 0) return rate;
    }
  }
  return null;
}

/** Map an HTTP failure to a user-friendly error. */
function assertOk(response: HttpResponse, what: string, sessionOn403: boolean): void {
  const { status } = response;
  if (status === 401 || (status === 403 && sessionOn403)) throw new Error(SESSION_MESSAGE);
  if (status === 403) throw new Error(`TD WebBroker refused access (${what}).`);
  if (status === 404) throw new Error(`TD WebBroker endpoint not found (${what}).`);
  if (status >= 500) {
    throw new Error(`TD WebBroker is having problems (${what}, HTTP ${status}). Please try again later.`);
  }
  if (status < 200 || status >= 300) throw new Error(`TD WebBroker error: HTTP ${status} (${what}).`);
  // A signed-out session answers with the HTML sign-in page instead of JSON.
  if (/^\s*</.test(response.responseText || '')) throw new Error(SESSION_MESSAGE);
}

/**
 * Create the TD WebBroker client.
 *
 * @param httpClient - HTTP adapter (the browser forwards the session cookies)
 * @returns API client
 */
export function createApi(httpClient: HttpClient): TdApiClient {
  let accountCache: TdAccount[] | null = null;

  async function call<T>(
    method: 'GET' | 'POST',
    path: string,
    what: string,
    body?: object,
    sessionOn403 = false,
  ): Promise<T> {
    const separator = path.includes('?') ? '&' : '?';
    const response = await httpClient.request({
      method,
      url: `${REST_ROOT}${path}${separator}AJAXREQUEST=1`,
      headers: body
        ? { Accept: 'application/json', 'Content-Type': 'application/json' }
        : { Accept: 'application/json' },
      ...(body ? { data: JSON.stringify(body) } : {}),
    });
    assertOk(response, what, sessionOn403);
    return parseJsonBody<T>(response.responseText, `TD WebBroker (${what})`);
  }

  async function loadAccounts(): Promise<TdAccount[]> {
    // 403 on the account list means the session is gone.
    accountCache = normalizeAccounts(await call<unknown>('GET', '/v2/accountsV2', 'accounts', undefined, true));
    return accountCache;
  }

  async function getAccount(accountId: string): Promise<TdAccount> {
    const find = (list: TdAccount[] | null) => list?.find((account) => account.accountId === accountId);
    const account = find(accountCache) || find(await loadAccounts());
    if (!account) throw new Error(`TD WebBroker account ${accountId} was not found. It may be closed.`);
    return account;
  }

  function getBalanceSnapshot(accountId: string): Promise<TdBalanceSnapshot> {
    return readOnce(`td:balance:${accountId}`, async () => {
      const account = await getAccount(accountId);
      const details = await call<TdDetailsResponse>(
        'GET',
        `/v2/accountsV2/${encodeURIComponent(account.apiId)}/details?filter=HOLDINGS_BALANCES`,
        'balances',
      );
      const balances = details?.additionalDetails?.HOLDINGS_BALANCES ?? {};
      const total = num(balances.realTimeTotalMarketValue);
      if (total === null) throw new Error('TD WebBroker did not return a current balance for this account.');
      return {
        currency: String(details?.currency || account.currency),
        totalMarketValue: total,
        cashBalance: num(balances.realTimeCashBalance),
        securityMarketValue: num(balances.realTimeSecurityMarketValue) ?? 0,
        asOf: typeof balances.realTimeAsOfDate === 'string' ? balances.realTimeAsOfDate : null,
      };
    });
  }

  async function fetchActivityPages(
    accountId: string,
    range?: { startDate: string; endDate: string },
  ): Promise<TdActivityRecord[]> {
    const account = await getAccount(accountId);
    const filter = range
      ? {
          startDate: toTdTimestamp(range.startDate),
          endDate: toTdTimestamp(range.endDate, true),
          dateType: 'TRADE_DATE',
          sortBy: 'TRADE_DATE',
          sortDirection: 'DESC',
        }
      : {};
    const records: TdActivityRecord[] = [];
    let restartToken = '';
    for (let page = 0; page < MAX_ACTIVITY_PAGES; page += 1) {
      const body = await call<TdActivityResponse>('POST', '/v2/accountsV2/activity/search-requests', 'activity', {
        accountId: account.apiId,
        restartToken,
        ...filter,
      });
      records.push(...(Array.isArray(body?.records) ? body.records : []));
      restartToken = String(body?.pagination?.restartToken || '');
      if (!restartToken) return records;
    }
    throw new Error('TD WebBroker activity kept paging past the limit; the history is incomplete.');
  }

  async function searchActivity(
    accountId: string,
    range?: { startDate: string; endDate: string },
  ): Promise<TdActivityRecord[]> {
    if (!range) {
      return readOnce(`td:activity:${accountId}:recent`, () => fetchActivityPages(accountId));
    }
    const cached = await readOnce(
      `td:activity:${accountId}:${range.endDate}`,
      async () => ({ startDate: range.startDate, records: await fetchActivityPages(accountId, range) }),
      (earlier) => earlier.startDate <= range.startDate,
    );
    if (cached.startDate === range.startDate) return cached.records;
    return cached.records.filter((record) => {
      const date = tdDate(record.tradeDate);
      return !date || date >= range.startDate;
    });
  }

  /** Orders of one account. The response covers every account, so a sync asks for it once. */
  async function fetchOrders(accountId: string, path: string, what: string): Promise<TdOpenOrder[]> {
    const account = await getAccount(accountId);
    const body = await readOnce(`td:${path}`, () => call<TdOrdersResponse>('GET', path, what));
    const terms = Array.isArray(body?.orderTerms) ? body.orderTerms : [];
    return terms
      .filter((term) => term.accountInfo?.accountId === account.apiId || term.accountInfo?.accountNumber === accountId)
      .flatMap((term) =>
        (term.order || []).map((order) => ({
          ...order,
          accountNumber: accountId,
          orderSubmissionDate: term.orderSubmissionDate,
        })),
      );
  }

  async function getOpenOrders(accountId: string): Promise<TdOpenOrder[]> {
    return fetchOrders(accountId, '/v3/orders', 'orders');
  }

  async function getHistoricalOrders(accountId: string): Promise<TdOpenOrder[]> {
    return fetchOrders(accountId, '/v3/orders/historical', 'historical orders');
  }

  async function getFxRate(from: string, to: string): Promise<number> {
    if (from === to) return 1;
    const rates = await readOnce('td:fx-rates', () => call<unknown>('GET', '/v1/fx/rates', 'exchange rates'));
    const rate = pickFxRate(rates, from, to);
    if (rate === null) throw new Error(`TD WebBroker did not return a ${from} to ${to} exchange rate.`);
    return rate;
  }

  return {
    async checkConnection() {
      await loadAccounts();
    },
    async getAccountsSummary() {
      const accounts = await readOnce('td:accounts', loadAccounts);
      debugLog(`[TD WebBroker] ${accounts.length} account side(s) found`);
      return accounts;
    },
    getAccount,
    getBalanceSnapshot,
    async getBalance(accountId: string) {
      const snapshot = await getBalanceSnapshot(accountId);
      const fxRate = await getFxRate(snapshot.currency || 'CAD', 'CAD');
      return {
        currentBalance: Math.round(snapshot.totalMarketValue * fxRate * 100) / 100,
        currency: 'CAD' as const,
        nativeBalance: snapshot.totalMarketValue,
        nativeCurrency: snapshot.currency,
        fxRate,
      };
    },
    getFxRate,
    async getPositions(accountId: string) {
      const account = await getAccount(accountId);
      // Used to look up symbols for transactions and again for holdings
      const body = await readOnce(`td:positions:${accountId}`, () =>
        call<TdPositionsResponse>(
          'GET',
          `/v2/accountsV2/${encodeURIComponent(account.apiId)}/positions?includeQuotes=false&retrieveDataWhenMarketIsClosed=true`,
          'positions',
        ),
      );
      const cash =
        num(body?.accountDetails?.additionalDetails?.HOLDINGS_BALANCES?.realTimeCashBalance) ??
        num(body?.accountDetails?.cashBalance);
      return {
        currency: account.currency,
        records: Array.isArray(body?.records) ? body.records : [],
        isListed: Array.isArray(body?.records),
        cashBalance: cash,
      };
    },
    searchActivity,
    getOpenOrders,
    getHistoricalOrders,
    getBalanceTrend(accountId: string) {
      return readOnce(`td:balance-trend:${accountId}`, async () => {
        const account = await getAccount(accountId);
        const body = await call<TdChartResponse>(
          'GET',
          `/v2/performance/chart-data?accountId=${encodeURIComponent(account.apiId)}&period=SINCE_INCEPTION&weightedReturnType=TIME_WEIGHTED&annual-target=2`,
          'balance trend',
        );
        const points = body?.balanceTrendChart?.DOLLAR_PORTFOLIO;
        return {
          currency: String(body?.currency || account.currency),
          startDate: typeof body?.startDate === 'string' ? body.startDate : null,
          points: Array.isArray(points) ? points : [],
        };
      });
    },
  };
}
