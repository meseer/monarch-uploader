/**
 * Webull Canada REST API client.
 *
 * Calls `https://catrade.wbcasecurities.com/api/trading/v1/...` using session
 * cookies (`web_lt`, `web_did`) and `sessionStorage` (`trade.tk`) read on
 * demand via the auth handler (ADR-010). Requests are signed via Webull's
 * page-level `WebullCaptcha.encryptRequest` helper.
 *
 * Only read endpoints are called; order placement/modification endpoints are
 * never invoked.
 *
 * @module integrations/webull/source/api
 */

import type { HttpClient, HttpResponse } from '../../../core/httpClient';
import { extendReadCache, readOnce } from '../../../core/readCache';
import { debugLog } from '../../../core/utils';
import type { IntegrationAuth } from '../../types';
import { normalizeAccounts } from './accounts';
import { readWebullCredentials, type WebullCredentials } from './auth';
import type {
  WebullAccount,
  WebullAssetsSummaryResponse,
  WebullCurrencyCapital,
  WebullRawFundingTransfer,
  WebullRawOrderGroup,
  WebullRawOrderItem,
  WebullRawPosition,
  WebullRawStatementItem,
  WebullStatementFileResponse,
  WebullStatementListResponse,
} from './types';

export const WEBULL_API_BASE = 'https://catrade.wbcasecurities.com/api/trading/v1';

/** Static public client signing key from Webull Canada's web bundle (not a user credential). */
const WEBULL_CLIENT_SIGNING_KEY = 'IxndllhUtGX5c1wC8xXp6YsqgNHLbaUz';

const SESSION_MESSAGE = 'Not signed in to Webull Canada. Sign in on webull.ca, then try again.';
const TRADE_TOKEN_MESSAGE = 'Webull Canada trading session expired. Reload webull.ca/center/ and try again.';
const SIGNER_MESSAGE = 'Webull Canada request signer is unavailable. Reload webull.ca/center/ and try again.';

const ORDER_PAGE_SIZE = 50;
const MAX_ORDER_PAGES = 40;
const STATEMENT_PAGE_SIZE = 20;
const MAX_STATEMENT_PAGES = 20;

/** Shape of Webull's page-level request signing helper (`window.WebullCaptcha`). */
export interface WebullRequestSigner {
  _rq(): string;
  encryptRequest(params: {
    url: string;
    headers: Record<string, string>;
    body?: string;
    public_secretKey: string;
  }): Record<string, string>;
}

/** Balance result in CAD for Monarch. */
export interface WebullBalance {
  currentBalance: number;
  currency: 'CAD';
  totalMarketValue: number;
  totalCash: number;
  currencyCapital: WebullCurrencyCapital[];
}

/** Positions + per-currency cash snapshot from `assets/summary`. */
export interface WebullPositionsSnapshot {
  positions: WebullRawPosition[];
  currencyCapital: WebullCurrencyCapital[];
  /** False when Webull left out one of the two lists, which is not the same as an empty one */
  isWhole: boolean;
}

export interface WebullApiClient {
  checkConnection(): Promise<void>;
  getAccountsSummary(): Promise<WebullAccount[]>;
  getAssetsSummary(accountId: string): Promise<WebullAssetsSummaryResponse>;
  getBalance(accountId: string): Promise<WebullBalance>;
  getPositions(accountId: string): Promise<WebullPositionsSnapshot>;
  getOrders(accountId: string, fromDate?: string): Promise<WebullRawOrderItem[]>;
  getFundingTransfers(accountId: string): Promise<WebullRawFundingTransfer[]>;
  getStatementDates(accountId: string): Promise<string[]>;
  listStatements(accountId: string): Promise<WebullRawStatementItem[]>;
  downloadStatementPdf(accountId: string, recordId: string): Promise<ArrayBuffer>;
}

/**
 * Parse raw Webull JSON while quoting 15+ digit integer IDs (such as 18-digit
 * `secAccountId`) so JavaScript does not lose 64-bit integer precision.
 *
 * @param text - Raw JSON response text
 * @returns Parsed JSON value
 */
export function parseWebullJson<T = unknown>(text: string): T {
  const safe = text.replace(
    /"(secAccountId|userId|orderId|id|comboId|transferId|billId|tickerId)"\s*:\s*(\d{15,})/g,
    '"$1":"$2"',
  );
  return JSON.parse(safe) as T;
}

/* eslint-disable no-underscore-dangle */
declare const unsafeWindow: Record<string, unknown> | undefined;

function isWebullSigner(value: unknown): value is WebullRequestSigner {
  const candidate = value as WebullRequestSigner | undefined;
  return Boolean(candidate && typeof candidate.encryptRequest === 'function' && typeof candidate._rq === 'function');
}

function generateRequestId(signer: WebullRequestSigner): string {
  return signer._rq();
}
/* eslint-enable no-underscore-dangle */

/**
 * Resolve Webull's page-level `WebullCaptcha` helper from `window` or `unsafeWindow`.
 *
 * @returns Request signer, or null when unavailable
 */
export function getWebullSigner(): WebullRequestSigner | null {
  const win = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : null;
  if (isWebullSigner(win?.WebullCaptcha)) {
    return win.WebullCaptcha;
  }
  const directUnsafe = typeof unsafeWindow !== 'undefined' ? unsafeWindow : undefined;
  if (isWebullSigner(directUnsafe?.WebullCaptcha)) {
    return directUnsafe.WebullCaptcha;
  }
  const globalUnsafe = (globalThis as unknown as Record<string, unknown>).unsafeWindow as
    | Record<string, unknown>
    | undefined;
  if (isWebullSigner(globalUnsafe?.WebullCaptcha)) {
    return globalUnsafe.WebullCaptcha;
  }
  return null;
}

/** Parse a finite number from a numeric string or number. */
function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** Read Webull credentials from an injected auth handler or directly from page cookies/sessionStorage. */
function requireCredentials(auth: IntegrationAuth | null): WebullCredentials {
  const raw = (
    typeof auth?.getCredentials === 'function' ? auth.getCredentials() : readWebullCredentials()
  ) as Partial<WebullCredentials> | null;
  if (!raw?.accessToken || !raw?.deviceId) {
    throw new Error(SESSION_MESSAGE);
  }
  return {
    accessToken: raw.accessToken,
    deviceId: raw.deviceId,
    tradeToken: raw.tradeToken ?? null,
  };
}

/** Build and sign the minimal required Webull request headers. */
function buildSignedHeaders(
  url: string,
  creds: WebullCredentials,
  signer: WebullRequestSigner,
  bodyStr?: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    access_token: creds.accessToken,
    app: 'ca',
    'app-group': 'broker',
    appid: 'wb_web_ca',
    'device-type': 'Web',
    did: creds.deviceId,
    os: 'web',
    platform: 'web',
    reqid: generateRequestId(signer),
    t_time: String(Date.now()),
    ver: '1.0.0',
  };
  if (creds.tradeToken) {
    headers.t_token = creds.tradeToken;
  }
  if (bodyStr !== undefined) {
    headers['content-type'] = 'application/json';
  }
  return signer.encryptRequest({
    url,
    headers,
    body: bodyStr,
    public_secretKey: WEBULL_CLIENT_SIGNING_KEY,
  });
}

/** Inspect an HTTP response from Webull and parse its JSON body or throw a descriptive error. */
function handleResponse<T>(response: HttpResponse, label: string): T {
  const text = response.responseText || '';
  if (response.status === 401) {
    throw new Error(SESSION_MESSAGE);
  }
  if (response.status === 403) {
    if (text.includes('trade.token.expire')) {
      throw new Error(TRADE_TOKEN_MESSAGE);
    }
    throw new Error(`Webull Canada rejected ${label} (HTTP 403).`);
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Webull Canada ${label} failed (HTTP ${response.status}).`);
  }
  try {
    return parseWebullJson<T>(text);
  } catch (error) {
    throw new Error(`Webull Canada ${label} returned invalid JSON: ${(error as Error).message}`, { cause: error });
  }
}

/**
 * Create the Webull Canada API client.
 *
 * @param httpClient - Environment-agnostic HTTP client
 * @param auth - Auth handler supplying session tokens on demand
 * @param signerOverride - Optional request signer override for tests
 * @returns Webull Canada API client
 */
export function createApi(
  httpClient: HttpClient,
  auth: IntegrationAuth | null,
  signerOverride?: WebullRequestSigner,
): WebullApiClient {
  const secAccountIds = new Map<string, string>();
  const summaryCache = new Map<string, WebullAssetsSummaryResponse>();

  async function requestJson<T>(
    path: string,
    label: string,
    method: 'GET' | 'POST' = 'GET',
    bodyObj?: Record<string, unknown>,
  ): Promise<T> {
    const creds = requireCredentials(auth);
    const signer = signerOverride ?? getWebullSigner();
    if (!signer) {
      throw new Error(SIGNER_MESSAGE);
    }
    const url = `${WEBULL_API_BASE}${path}`;
    const bodyStr = bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined;
    const headers = buildSignedHeaders(url, creds, signer, bodyStr);
    const response = await httpClient.request({ method, url, headers, data: bodyStr });
    return handleResponse<T>(response, label);
  }

  function getAccountsSummary(): Promise<WebullAccount[]> {
    return readOnce('webull:accounts', async () => {
      const raw = await requestJson<unknown>('/global/tradetab/display', 'account list');
      const accounts = normalizeAccounts(raw);
      accounts.forEach((account) => {
        secAccountIds.set(account.accountId, account.secAccountId);
      });
      return accounts;
    });
  }

  async function resolveSecAccountId(accountId: string): Promise<string> {
    const cached = secAccountIds.get(accountId);
    if (cached) return cached;
    await getAccountsSummary();
    const resolved = secAccountIds.get(accountId);
    if (!resolved) {
      throw new Error(`Webull Canada account ${accountId} was not found.`);
    }
    return resolved;
  }

  function getAssetsSummary(accountId: string): Promise<WebullAssetsSummaryResponse> {
    return readOnce(`webull:assets-summary:${accountId}`, async () => {
      const secAccountId = await resolveSecAccountId(accountId);
      const summary = await requestJson<WebullAssetsSummaryResponse>(
        `/assets/summary?secAccountId=${encodeURIComponent(secAccountId)}`,
        'assets summary',
      );
      summaryCache.set(accountId, summary);
      return summary;
    });
  }

  async function checkConnection(): Promise<void> {
    const accounts = await getAccountsSummary();
    if (accounts.length === 0) {
      throw new Error(SESSION_MESSAGE);
    }
  }

  async function getBalance(accountId: string): Promise<WebullBalance> {
    const summary = await getAssetsSummary(accountId);
    const capital = summary.capital;
    const currentBalance = toNumber(capital?.netLiquidationValue);
    if (currentBalance === null) {
      throw new Error(`Webull Canada assets summary for ${accountId} is missing netLiquidationValue.`);
    }
    return {
      currentBalance,
      currency: 'CAD',
      totalMarketValue: toNumber(capital?.totalMarketValue) ?? 0,
      totalCash: toNumber(capital?.totalCash) ?? 0,
      currencyCapital: Array.isArray(capital?.currencyCapital) ? capital.currencyCapital : [],
    };
  }

  async function getPositions(accountId: string): Promise<WebullPositionsSnapshot> {
    const summary = summaryCache.get(accountId) ?? (await getAssetsSummary(accountId));
    const { positions, capital } = summary;
    return {
      positions: Array.isArray(positions) ? positions : [],
      currencyCapital: Array.isArray(capital?.currencyCapital) ? capital.currencyCapital : [],
      isWhole:
        (Array.isArray(positions) || toNumber(capital?.totalMarketValue) === 0) &&
        Array.isArray(capital?.currencyCapital) &&
        capital.currencyCapital.length > 0,
    };
  }

  async function getOrders(accountId: string, fromDate?: string): Promise<WebullRawOrderItem[]> {
    const secAccountId = await resolveSecAccountId(accountId);
    // Subtract a 7-day buffer when stopping early so late-settling orders are not missed.
    const cutoffMs = fromDate ? new Date(`${fromDate}T00:00:00Z`).getTime() - 7 * 86400_000 : null;

    const state = await extendReadCache(
      `webull:orders:${accountId}`,
      () => ({
        items: [] as WebullRawOrderItem[],
        lastId: undefined as string | undefined,
        pages: 0,
        oldestMs: Infinity,
        done: false,
      }),
      async (cached) => {
        while (!cached.done && cached.pages < MAX_ORDER_PAGES && (cutoffMs === null || cached.oldestMs >= cutoffMs)) {
          const payload: Record<string, unknown> = { secAccountId, pageSize: ORDER_PAGE_SIZE };
          if (cached.lastId) payload.lastId = cached.lastId;

          const groups = await requestJson<WebullRawOrderGroup[]>(
            `/order/list?secAccountId=${encodeURIComponent(secAccountId)}`,
            'order list',
            'POST',
            payload,
          );
          cached.pages += 1;
          if (!Array.isArray(groups) || groups.length === 0) {
            cached.done = true;
            break;
          }

          for (const group of groups) {
            for (const item of group.items || []) {
              cached.items.push(item);
              const ts = item.filledTime0 ?? item.createTime0;
              if (typeof ts === 'number' && Number.isFinite(ts) && ts < cached.oldestMs) {
                cached.oldestMs = ts;
              }
            }
          }

          const nextLastId = groups[groups.length - 1]?.id;
          if (groups.length < ORDER_PAGE_SIZE || !nextLastId || nextLastId === cached.lastId) {
            cached.done = true;
            break;
          }
          cached.lastId = nextLastId;
          if (cutoffMs !== null && cached.oldestMs < cutoffMs) {
            debugLog(`[Webull] Stopping order pagination at page ${cached.pages} (before ${fromDate})`);
          }
        }
      },
    );

    return [...state.items];
  }

  async function fetchTransfersByDirection(
    secAccountId: string,
    direction: 'INCOMING' | 'OUTGOING',
  ): Promise<WebullRawFundingTransfer[]> {
    const collected: WebullRawFundingTransfer[] = [];
    let lastTransferId: string | undefined;

    for (let page = 0; page < MAX_ORDER_PAGES; page += 1) {
      const payload: Record<string, unknown> = { direction, pageSize: ORDER_PAGE_SIZE };
      if (lastTransferId) payload.lastTransferId = lastTransferId;

      const list = await requestJson<WebullRawFundingTransfer[]>(
        `/funding/transfer/list?secAccountId=${encodeURIComponent(secAccountId)}`,
        'funding transfer list',
        'POST',
        payload,
      );
      if (!Array.isArray(list) || list.length === 0) break;

      list.forEach((item) => {
        collected.push({ ...item, direction: item.direction || direction });
      });

      const lastItem = list[list.length - 1];
      const nextId = String(lastItem?.transferId ?? lastItem?.id ?? '').trim();
      if (list.length < ORDER_PAGE_SIZE || !nextId || nextId === lastTransferId) break;
      lastTransferId = nextId;
    }

    return collected;
  }

  function getFundingTransfers(accountId: string): Promise<WebullRawFundingTransfer[]> {
    return readOnce(`webull:transfers:${accountId}`, async () => {
      const secAccountId = await resolveSecAccountId(accountId);
      const [incoming, outgoing] = await Promise.all([
        fetchTransfersByDirection(secAccountId, 'INCOMING'),
        fetchTransfersByDirection(secAccountId, 'OUTGOING'),
      ]);
      return [...incoming, ...outgoing];
    });
  }

  async function getStatementDates(accountId: string): Promise<string[]> {
    const secAccountId = await resolveSecAccountId(accountId);
    const dates = await requestJson<string[]>(
      `/statement/web/getStatementDate?secAccountId=${encodeURIComponent(secAccountId)}`,
      'statement dates',
      'POST',
      { type: 'ACCOUNT_STATEMENT' },
    );
    return Array.isArray(dates) ? dates.filter((d) => typeof d === 'string' && d.trim().length > 0) : [];
  }

  function listStatements(accountId: string): Promise<WebullRawStatementItem[]> {
    return readOnce(`webull:statements:${accountId}`, async () => {
      const secAccountId = await resolveSecAccountId(accountId);
      const collected: WebullRawStatementItem[] = [];

      for (let pageNo = 1; pageNo <= MAX_STATEMENT_PAGES; pageNo += 1) {
        const resp = await requestJson<WebullStatementListResponse>(
          `/statement/listStatement?secAccountId=${encodeURIComponent(secAccountId)}`,
          'statement list',
          'POST',
          { pageNo, pageSize: STATEMENT_PAGE_SIZE, type: 'ACCOUNT_STATEMENT' },
        );
        const items = Array.isArray(resp?.data) ? resp.data : [];
        collected.push(...items);
        const totalPage = resp?.pagination?.totalPage ?? 1;
        if (items.length < STATEMENT_PAGE_SIZE || pageNo >= totalPage) break;
      }

      return collected;
    });
  }

  function downloadStatementPdf(accountId: string, recordId: string): Promise<ArrayBuffer> {
    return readOnce(`webull:statement-pdf:${accountId}:${recordId}`, async () => {
      const secAccountId = await resolveSecAccountId(accountId);
      const fileInfo = await requestJson<WebullStatementFileResponse>(
        `/statement/queryStatementFile?secAccountId=${encodeURIComponent(secAccountId)}&recordId=${encodeURIComponent(recordId)}`,
        'statement file query',
      );
      const filePath = typeof fileInfo?.path === 'string' ? fileInfo.path.trim() : '';
      if (!filePath) {
        throw new Error(`Webull Canada statement ${recordId} is missing a download path.`);
      }

      const creds = requireCredentials(auth);
      const signer = signerOverride ?? getWebullSigner();
      if (!signer) {
        throw new Error(SIGNER_MESSAGE);
      }
      const url = `${WEBULL_API_BASE}/statement/download?secAccountId=${encodeURIComponent(secAccountId)}&path=${encodeURIComponent(filePath)}`;
      const headers = buildSignedHeaders(url, creds, signer);
      const response = await httpClient.request({
        method: 'POST',
        url,
        headers,
        responseType: 'arraybuffer',
      });
      if (response.status === 401) throw new Error(SESSION_MESSAGE);
      if (response.status === 403) {
        const text = response.responseText || '';
        throw new Error(
          text.includes('trade.token.expire')
            ? TRADE_TOKEN_MESSAGE
            : 'Webull Canada rejected statement download (HTTP 403).',
        );
      }
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Webull Canada statement download failed (HTTP ${response.status}).`);
      }
      const isArrayBuffer =
        response.response instanceof ArrayBuffer ||
        Object.prototype.toString.call(response.response) === '[object ArrayBuffer]';
      if (!isArrayBuffer) {
        throw new Error(`Webull Canada statement ${recordId} did not return binary PDF data.`);
      }
      return response.response as ArrayBuffer;
    });
  }

  return {
    checkConnection,
    getAccountsSummary,
    getAssetsSummary,
    getBalance,
    getPositions,
    getOrders,
    getFundingTransfers,
    getStatementDates,
    listStatements,
    downloadStatementPdf,
  };
}

export default { createApi, parseWebullJson, getWebullSigner };
