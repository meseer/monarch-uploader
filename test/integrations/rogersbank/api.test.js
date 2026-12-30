/**
 * Tests for the Rogers Bank API client
 *
 * Requests use the credentials captured from the bank page and the page's
 * own fetch, with the same headers the bank page sends.
 */

import { withReadCache } from '../../../src/core/readCache';
import { createApi } from '../../../src/integrations/rogersbank/source/api';
import {
  clearRogersBankCredentials,
  installRogersBankNetworkHooks,
} from '../../../src/integrations/rogersbank/source/credentialCapture';
import { readAccountNameFromPage, DEFAULT_ACCOUNT_NAME } from '../../../src/integrations/rogersbank/source/accountName';
import {
  ACCOUNT_ID,
  CUSTOMER_ID,
  ACCOUNT_DETAIL_URL,
  PROFILE_URL,
  PAGE_HEADERS,
  CAPTURED,
  installFakeXhr,
  sendPageXhr,
  useInMemoryGmStorage,
  expectNoCredentialsInCalls,
} from '../../helpers/rogersBankPage';

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

vi.mock('../../../src/ui/toast', () => ({
  default: { show: vi.fn() },
}));

import { debugLog } from '../../../src/core/utils';

const API_BASE = `https://selfserve.apis.rogersbank.com/corebank/v1/account/${ACCOUNT_ID}/customer/${CUSTOMER_ID}`;

/** A fetch response with a JSON body */
function jsonResponse(data, { ok = true, status = 200, statusText = 'OK' } = {}) {
  return { ok, status, statusText, text: vi.fn().mockResolvedValue(JSON.stringify(data)) };
}

/** Capture credentials from a page request, then swap in a fetch mock for the API */
function connect() {
  installRogersBankNetworkHooks();
  sendPageXhr(ACCOUNT_DETAIL_URL);
  const apiFetch = vi.fn();
  globalThis.fetch = apiFetch;
  return apiFetch;
}

describe('Rogers Bank API', () => {
  let api;

  beforeEach(() => {
    clearRogersBankCredentials();
    vi.clearAllMocks();
    useInMemoryGmStorage();
    installFakeXhr();
    globalThis.fetch = vi.fn();
    document.body.innerHTML = '';
    api = createApi();
  });

  describe('before the page has made an API request', () => {
    test('checkConnection throws a friendly error', async () => {
      await expect(api.checkConnection()).rejects.toThrow('Rogers Bank is not connected yet');
    });

    test('checkConnection throws while only some credentials are captured', async () => {
      installRogersBankNetworkHooks();
      sendPageXhr(PROFILE_URL, { Authorization: PAGE_HEADERS.Authorization });

      await expect(api.checkConnection()).rejects.toThrow('Rogers Bank is not connected yet');
    });

    test('getAccountsSummary throws instead of returning no accounts', async () => {
      await expect(api.getAccountsSummary()).rejects.toThrow('Rogers Bank is not connected yet');
    });

    test('makes no request', async () => {
      await expect(api.getBalance(ACCOUNT_ID)).rejects.toThrow('Rogers Bank is not connected yet');
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });
  });

  describe('getAccountsSummary', () => {
    test('returns the captured account, named as the page shows it', async () => {
      connect();
      document.body.innerHTML =
        '<h2 id="mastercard-title"><span>Example</span> <span> World Elite </span><span></span></h2>';

      await expect(api.checkConnection()).resolves.toBeUndefined();
      await expect(api.getAccountsSummary()).resolves.toEqual([
        { accountId: ACCOUNT_ID, displayName: 'Example World Elite' },
      ]);
    });
  });

  describe('getAccountDetails', () => {
    test('is requested once per sync for the credit limit and the balance', async () => {
      const apiFetch = connect();
      apiFetch.mockResolvedValue(
        jsonResponse({
          statusCode: '200',
          accountDetail: { currentBalance: { value: '100' }, creditLimit: { value: '5000' } },
        }),
      );
      await withReadCache(async () => {
        expect(await api.getCreditLimit(ACCOUNT_ID)).toBe(5000);
        expect(await api.getBalance(ACCOUNT_ID)).toEqual({ currentBalance: 100 });
      });
      expect(apiFetch).toHaveBeenCalledTimes(1);
    });

    test('sends the bank page headers to the account details endpoint', async () => {
      const apiFetch = connect();
      apiFetch.mockResolvedValue(
        jsonResponse({
          statusCode: '200',
          accountDetail: {
            currentBalance: { value: '1234.56' },
            creditLimit: { value: '5000' },
            openedDate: '2020-01-15',
          },
        }),
      );

      const details = await api.getAccountDetails(ACCOUNT_ID);

      expect(details).toEqual({ balance: 1234.56, creditLimit: 5000, openedDate: '2020-01-15' });
      expect(apiFetch).toHaveBeenCalledWith(`${API_BASE}/detail`, {
        method: 'GET',
        headers: {
          accept: 'application/json, text/plain, */*',
          accountid: CAPTURED.accountIdEncoded,
          authorization: CAPTURED.authToken,
          channel: '101',
          customerid: CAPTURED.customerIdEncoded,
          deviceid: CAPTURED.deviceId,
          isrefresh: 'false',
        },
      });
    });

    test('reports a missing credit limit and opening date as null', async () => {
      connect().mockResolvedValue(
        jsonResponse({
          statusCode: '200',
          accountDetail: { currentBalance: { value: 10 }, creditLimit: { value: 'n/a' } },
        }),
      );

      await expect(api.getAccountDetails(ACCOUNT_ID)).resolves.toEqual({
        balance: 10,
        creditLimit: null,
        openedDate: null,
      });
    });

    test('throws on an API error status', async () => {
      connect().mockResolvedValue(jsonResponse({ statusCode: '500' }));

      await expect(api.getAccountDetails(ACCOUNT_ID)).rejects.toThrow('Rogers Bank API returned error status: 500');
    });

    test.each([
      ['missing', {}],
      ['empty', { currentBalance: { value: '' } }],
      ['not a number', { currentBalance: { value: 'n/a' } }],
    ])('throws when the balance is %s', async (_label, accountDetail) => {
      connect().mockResolvedValue(jsonResponse({ statusCode: '200', accountDetail }));

      await expect(api.getAccountDetails(ACCOUNT_ID)).rejects.toThrow('Current balance not found');
    });

    test.each([401, 403])('reports an expired session on HTTP %s', async (status) => {
      connect().mockResolvedValue(jsonResponse({}, { ok: false, status, statusText: 'Denied' }));

      await expect(api.getAccountDetails(ACCOUNT_ID)).rejects.toThrow('Rogers Bank session expired');
    });

    test('reports other HTTP failures with their status', async () => {
      connect().mockResolvedValue(jsonResponse({}, { ok: false, status: 503, statusText: 'Service Unavailable' }));

      await expect(api.getAccountDetails(ACCOUNT_ID)).rejects.toThrow(
        'Rogers Bank API request failed: 503 Service Unavailable',
      );
    });

    test('propagates network errors', async () => {
      connect().mockRejectedValue(new Error('Network error'));

      await expect(api.getAccountDetails(ACCOUNT_ID)).rejects.toThrow('Network error');
    });

    test('refuses an account other than the one the page is signed in to', async () => {
      const apiFetch = connect();

      await expect(api.getAccountDetails('99999')).rejects.toThrow('signed in to a different account');
      expect(apiFetch).not.toHaveBeenCalled();
    });

    test('never logs a credential or account ID', async () => {
      connect().mockResolvedValue(
        jsonResponse({ statusCode: '200', accountDetail: { currentBalance: { value: '1' } } }),
      );

      await api.getAccountDetails(ACCOUNT_ID);

      expect(debugLog).toHaveBeenCalledWith('[rogersbank] GET', '/corebank/v1/account/{id}/customer/{id}/detail');
      expectNoCredentialsInCalls(debugLog, [ACCOUNT_ID, CUSTOMER_ID]);
    });
  });

  describe('getBalance and getCreditLimit', () => {
    test('read the account details', async () => {
      connect().mockResolvedValue(
        jsonResponse({
          statusCode: '200',
          accountDetail: { currentBalance: { value: '-25.50' }, creditLimit: { value: 3000 } },
        }),
      );

      await expect(api.getBalance(ACCOUNT_ID)).resolves.toEqual({ currentBalance: -25.5 });
      await expect(api.getCreditLimit(ACCOUNT_ID)).resolves.toBe(3000);
    });
  });

  describe('getTransactions', () => {
    test('requests the maximum number of activity pages for the date range', async () => {
      const apiFetch = connect();
      const activities = [{ referenceNumber: 'R2' }, { referenceNumber: 'R1' }];
      apiFetch.mockResolvedValue(jsonResponse({ activitySummary: { totalCount: 2, activities } }));

      const result = await api.getTransactions(ACCOUNT_ID, '2026-01-01', '2026-01-31');

      expect(apiFetch).toHaveBeenCalledWith(
        `${API_BASE}/transactions?limit=0&offset=20&fromDate=2026-01-01&toDate=2026-01-31`,
        expect.objectContaining({ method: 'GET' }),
      );
      expect(result).toEqual({ transactions: activities, totalCount: 2, truncated: false });
    });

    test('reports a truncated list when the API limit is reached', async () => {
      connect().mockResolvedValue(jsonResponse({ activitySummary: { totalCount: 1000, activities: [] } }));

      await expect(api.getTransactions(ACCOUNT_ID, '2020-01-01', '2026-01-31')).resolves.toEqual(
        expect.objectContaining({ truncated: true, totalCount: 1000 }),
      );
    });

    test('treats a summary with no activities as empty', async () => {
      connect().mockResolvedValue(jsonResponse({ activitySummary: {} }));

      await expect(api.getTransactions(ACCOUNT_ID, '2026-01-01', '2026-01-31')).resolves.toEqual({
        transactions: [],
        totalCount: 0,
        truncated: false,
      });
    });

    test('throws when the response has no activity summary', async () => {
      connect().mockResolvedValue(jsonResponse({ statusCode: '200' }));

      await expect(api.getTransactions(ACCOUNT_ID, '2026-01-01', '2026-01-31')).rejects.toThrow(
        'missing activitySummary',
      );
    });

    test('throws a descriptive error on a body that is not JSON', async () => {
      connect().mockResolvedValue({ ok: true, status: 200, text: vi.fn().mockResolvedValue('<html>') });

      await expect(api.getTransactions(ACCOUNT_ID, '2026-01-01', '2026-01-31')).rejects.toThrow('Rogers Bank API');
    });

    test('shares account details and non-truncated transactions within a sync', async () => {
      const apiFetch = connect();
      const activities = [
        { referenceNumber: 'R2', date: '2026-01-20' },
        { referenceNumber: 'R1', date: '2026-01-05' },
      ];
      apiFetch.mockImplementation(async (url) => {
        if (url.includes('/detail')) {
          return jsonResponse({
            statusCode: '200',
            accountDetail: { currentBalance: { value: '10' }, creditLimit: { value: 5000 } },
          });
        }
        return jsonResponse({ activitySummary: { totalCount: 2, activities } });
      });

      await withReadCache(async () => {
        await api.getBalance(ACCOUNT_ID);
        await api.getAccountDetails(ACCOUNT_ID);
        expect(await api.getTransactions(ACCOUNT_ID, '2026-01-01', '2026-01-31')).toEqual({
          transactions: activities,
          totalCount: 2,
          truncated: false,
        });
        expect(await api.getTransactions(ACCOUNT_ID, '2026-01-10', '2026-01-31')).toEqual({
          transactions: [{ referenceNumber: 'R2', date: '2026-01-20' }],
          totalCount: 1,
          truncated: false,
        });
      });

      const urls = apiFetch.mock.calls.map(([url]) => url);
      expect(urls.filter((u) => u.includes('/detail'))).toHaveLength(1);
      expect(urls.filter((u) => u.includes('/transactions'))).toHaveLength(1);
    });
  });
});

describe('readAccountNameFromPage', () => {
  test('joins the non-empty spans of the card title', () => {
    document.body.innerHTML =
      '<div id="mastercard-title"><span> Example </span><span>  </span><span>Mastercard</span></div>';

    expect(readAccountNameFromPage()).toBe('Example Mastercard');
  });

  test('falls back to the default name when the title is missing or empty', () => {
    document.body.innerHTML = '';
    expect(readAccountNameFromPage()).toBe(DEFAULT_ACCOUNT_NAME);

    document.body.innerHTML = '<div id="mastercard-title"><span> </span></div>';
    expect(readAccountNameFromPage()).toBe(DEFAULT_ACCOUNT_NAME);
  });
});
