/**
 * Tests for Rogers Bank credential capture
 *
 * Rogers Bank credentials are captured from the bank page's own API requests
 * and held in memory for the current page only. They must never be written to
 * userscript (GM) storage. The real configStore is used (not mocked) so that a
 * re-introduced `setAuth` call would reach the in-memory GM store and fail the
 * storage assertions below.
 */

import {
  getRogersBankCredentials,
  checkRogersBankAuth,
  installRogersBankNetworkHooks,
  clearRogersBankCredentials,
  onCredentialsChange,
  describeEndpoint,
} from '../../../src/integrations/rogersbank/source/credentialCapture';

import {
  ACCOUNT_ID,
  CUSTOMER_ID,
  TRANSACTIONS_URL,
  REGENERATE_TOKEN_URL,
  ACCOUNT_DETAIL_URL,
  PROFILE_URL,
  PAGE_HEADERS,
  CAPTURED,
  installFakeXhr,
  sendPageXhr,
  useInMemoryGmStorage,
  expectNoCredentialsInStorage,
  expectNoCredentialsInCalls,
} from '../../helpers/rogersBankPage';

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

vi.mock('../../../src/ui/toast', () => ({
  default: {
    show: vi.fn(),
  },
}));

import { debugLog } from '../../../src/core/utils';
import toast from '../../../src/ui/toast';

/** The per-request diagnostics logged by the network hooks */
const observedRequestLogs = () =>
  debugLog.mock.calls
    .filter(([message]) => message === '[rogersbank] API request observed:')
    .map(([, details]) => details);

/** Credentials stored by older versions, to prove they are never read back */
const STORED_BY_OLD_VERSION = {
  rogersbank_config: JSON.stringify({
    auth: {
      authToken: 'Bearer old-stored-token',
      accountId: 'old-account',
      customerId: 'old-customer',
      accountIdEncoded: 'old-enc-account',
      customerIdEncoded: 'old-enc-customer',
      deviceId: 'old-device',
    },
  }),
  rogersbank_auth_token: 'Bearer old-legacy-token',
  rogersbank_account_id: 'old-legacy-account',
  rogersbank_customer_id: 'old-legacy-customer',
  rogersbank_device_id: 'old-legacy-device',
};

describe('Rogers Bank credential capture', () => {
  let gmStore;
  let pageFetch;
  let listener;
  let unsubscribe;

  beforeEach(() => {
    clearRogersBankCredentials();
    vi.clearAllMocks();
    listener = vi.fn();
    unsubscribe = onCredentialsChange(listener);
    gmStore = useInMemoryGmStorage();

    installFakeXhr();
    pageFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    globalThis.fetch = pageFetch;
  });

  afterEach(() => {
    unsubscribe();
  });

  describe('in-memory credentials', () => {
    test('start empty, without reading credentials stored by older versions', () => {
      gmStore = useInMemoryGmStorage(STORED_BY_OLD_VERSION);

      expect(getRogersBankCredentials()).toEqual({
        authToken: null,
        accountId: null,
        customerId: null,
        accountIdEncoded: null,
        customerIdEncoded: null,
        deviceId: null,
        lastUpdated: null,
      });
      expect(checkRogersBankAuth().authenticated).toBe(false);
      expect(GM_getValue).not.toHaveBeenCalled();
      expect(GM_setValue).not.toHaveBeenCalled();
    });

    test('are captured from the page and returned from memory', () => {
      installRogersBankNetworkHooks();
      sendPageXhr(TRANSACTIONS_URL);

      expect(getRogersBankCredentials()).toEqual({
        ...CAPTURED,
        lastUpdated: expect.any(String),
      });
      expect(checkRogersBankAuth()).toEqual({
        authenticated: true,
        credentials: expect.objectContaining(CAPTURED),
        source: 'intercepted',
      });
    });

    test('are returned as a copy that callers cannot mutate', () => {
      installRogersBankNetworkHooks();
      sendPageXhr(TRANSACTIONS_URL);

      const copy = getRogersBankCredentials();
      copy.authToken = 'tampered';

      expect(getRogersBankCredentials().authToken).toBe(CAPTURED.authToken);
    });

    test('are gone after a page reload, because nothing was persisted', async () => {
      installRogersBankNetworkHooks();
      sendPageXhr(TRANSACTIONS_URL);
      expect(checkRogersBankAuth().authenticated).toBe(true);

      // A page reload re-evaluates the module against the same GM storage
      vi.resetModules();
      const reloaded = await import('../../../src/integrations/rogersbank/source/credentialCapture');

      expect(reloaded.checkRogersBankAuth().authenticated).toBe(false);
      expect(reloaded.getRogersBankCredentials().authToken).toBeNull();
    });

    test('report unauthenticated while only some credentials are captured', () => {
      installRogersBankNetworkHooks();
      sendPageXhr(PROFILE_URL, {
        Authorization: PAGE_HEADERS.Authorization,
      });

      expect(getRogersBankCredentials().authToken).toBe(CAPTURED.authToken);
      expect(checkRogersBankAuth().authenticated).toBe(false);
    });
  });

  describe('no credential persistence', () => {
    test('capturing from an XHR request writes nothing to GM storage', () => {
      installRogersBankNetworkHooks();
      sendPageXhr(TRANSACTIONS_URL);

      expect(checkRogersBankAuth().authenticated).toBe(true);
      expect(GM_setValue).not.toHaveBeenCalled();
      expect(gmStore.size).toBe(0);
    });

    test('capturing from a fetch request writes nothing to GM storage', async () => {
      installRogersBankNetworkHooks();
      await globalThis.fetch(TRANSACTIONS_URL, { headers: PAGE_HEADERS });

      expect(checkRogersBankAuth().authenticated).toBe(true);
      expect(GM_setValue).not.toHaveBeenCalled();
      expect(gmStore.size).toBe(0);
    });

    test('a token refresh writes nothing to GM storage', () => {
      installRogersBankNetworkHooks();
      sendPageXhr(TRANSACTIONS_URL);
      const regen = sendPageXhr(REGENERATE_TOKEN_URL, {}, 'POST');
      regen.responseHeaders.Accesstoken = 'Bearer refreshed-token';
      regen.listeners.load.call(regen);

      expect(getRogersBankCredentials().authToken).toBe('Bearer refreshed-token');
      expect(GM_setValue).not.toHaveBeenCalled();
    });

    test('no credential value reaches storage alongside existing Rogers data', () => {
      gmStore = useInMemoryGmStorage({
        rogersbank_config: JSON.stringify({ settings: { lookbackDays: 7 } }),
        rogersbank_accounts_list: JSON.stringify([{ rogersbankAccount: { id: '12345' } }]),
      });

      installRogersBankNetworkHooks();
      sendPageXhr(TRANSACTIONS_URL);
      clearRogersBankCredentials();

      expect(GM_setValue).not.toHaveBeenCalled();
      expect(GM_deleteValue).not.toHaveBeenCalled();
      expectNoCredentialsInStorage(gmStore);
    });
  });

  describe('network hooks', () => {
    test('wraps XMLHttpRequest and fetch', () => {
      const originalSend = XMLHttpRequest.prototype.send;

      installRogersBankNetworkHooks();

      expect(XMLHttpRequest.prototype.send).not.toBe(originalSend);
      expect(globalThis.fetch).not.toBe(pageFetch);
    });

    test('notifies listeners when credentials are captured', () => {
      installRogersBankNetworkHooks();

      sendPageXhr(TRANSACTIONS_URL);

      expect(listener).toHaveBeenCalled();
    });

    test('stops notifying a listener once it unsubscribes', () => {
      installRogersBankNetworkHooks();
      unsubscribe();

      sendPageXhr(TRANSACTIONS_URL);

      expect(listener).not.toHaveBeenCalled();
    });

    test('still sends the page request and keeps the capture when a listener throws', () => {
      const sendSpy = vi.spyOn(XMLHttpRequest.prototype, 'send');
      installRogersBankNetworkHooks();
      listener.mockImplementationOnce(() => {
        throw new Error('listener failed');
      });

      expect(() => sendPageXhr(TRANSACTIONS_URL)).not.toThrow();
      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(checkRogersBankAuth().authenticated).toBe(true);
    });

    test('captures credentials from a fetch call with a Headers object', async () => {
      installRogersBankNetworkHooks();

      await globalThis.fetch(TRANSACTIONS_URL, { headers: new Headers(PAGE_HEADERS) });

      expect(getRogersBankCredentials()).toEqual(expect.objectContaining(CAPTURED));
    });

    test('passes the page request through to the original XHR send', () => {
      const sendSpy = vi.spyOn(XMLHttpRequest.prototype, 'send');
      installRogersBankNetworkHooks();

      sendPageXhr(TRANSACTIONS_URL);

      expect(sendSpy).toHaveBeenCalledTimes(1);
    });

    test('does not replace a captured token from a later non-transaction call', () => {
      installRogersBankNetworkHooks();
      sendPageXhr(TRANSACTIONS_URL);

      sendPageXhr(PROFILE_URL, {
        Authorization: 'Bearer other-token',
      });

      expect(getRogersBankCredentials().authToken).toBe(CAPTURED.authToken);
    });

    test('keeps the token when a regeneration response has no new token', () => {
      installRogersBankNetworkHooks();
      sendPageXhr(TRANSACTIONS_URL);
      const regen = sendPageXhr(REGENERATE_TOKEN_URL, {}, 'POST');
      regen.listeners.load.call(regen);

      expect(getRogersBankCredentials().authToken).toBe(CAPTURED.authToken);
    });

    test('captures a regenerated token from a fetch call', async () => {
      const response = {
        ok: true,
        headers: new Headers({ Accesstoken: 'Bearer fetch-refreshed-token' }),
      };
      pageFetch.mockResolvedValue(response);
      installRogersBankNetworkHooks();

      const result = await globalThis.fetch(REGENERATE_TOKEN_URL, {});

      expect(result).toBe(response);
      expect(getRogersBankCredentials().authToken).toBe('Bearer fetch-refreshed-token');
      expect(GM_setValue).not.toHaveBeenCalled();
    });

    test('propagates fetch errors from token regeneration', async () => {
      pageFetch.mockRejectedValue(new Error('Network error'));
      installRogersBankNetworkHooks();

      await expect(globalThis.fetch(REGENERATE_TOKEN_URL, {})).rejects.toThrow('Network error');
    });

    test('passes non-Rogers Bank fetch calls through untouched', async () => {
      installRogersBankNetworkHooks();

      await globalThis.fetch('https://example.com/api/data', {});

      expect(pageFetch).toHaveBeenCalledWith('https://example.com/api/data', {});
      expect(getRogersBankCredentials().authToken).toBeNull();
    });
  });

  describe('capture from any Rogers Bank API request', () => {
    test('connects from the account details request the landing page makes', () => {
      installRogersBankNetworkHooks();

      sendPageXhr(ACCOUNT_DETAIL_URL);

      expect(getRogersBankCredentials()).toEqual({ ...CAPTURED, lastUpdated: expect.any(String) });
      expect(checkRogersBankAuth().authenticated).toBe(true);
    });

    test('connects from a fetch request to any account endpoint', async () => {
      installRogersBankNetworkHooks();

      await globalThis.fetch(ACCOUNT_DETAIL_URL.replace('/detail', '/rewards/summary?year=2026'), {
        headers: new Headers(PAGE_HEADERS),
      });

      expect(getRogersBankCredentials()).toEqual(expect.objectContaining(CAPTURED));
      expect(checkRogersBankAuth().authenticated).toBe(true);
    });

    test('takes header credentials from a request with no IDs in its path, and the IDs from a later path', () => {
      installRogersBankNetworkHooks();

      sendPageXhr(PROFILE_URL);

      expect(getRogersBankCredentials()).toEqual(
        expect.objectContaining({
          authToken: CAPTURED.authToken,
          accountIdEncoded: CAPTURED.accountIdEncoded,
          customerIdEncoded: CAPTURED.customerIdEncoded,
          deviceId: CAPTURED.deviceId,
          accountId: null,
          customerId: null,
        }),
      );
      expect(checkRogersBankAuth().authenticated).toBe(false);

      sendPageXhr(ACCOUNT_DETAIL_URL, {});

      expect(getRogersBankCredentials()).toEqual(expect.objectContaining(CAPTURED));
      expect(checkRogersBankAuth().authenticated).toBe(true);
    });

    test('picks up a token the page has rotated from its next fully authenticated request', () => {
      installRogersBankNetworkHooks();
      sendPageXhr(ACCOUNT_DETAIL_URL);

      sendPageXhr(TRANSACTIONS_URL, { ...PAGE_HEADERS, Authorization: 'Bearer rotated-token' });

      expect(getRogersBankCredentials().authToken).toBe('Bearer rotated-token');
    });

    test('only fills gaps from a request that lacks some credential headers', () => {
      installRogersBankNetworkHooks();
      sendPageXhr(ACCOUNT_DETAIL_URL);

      sendPageXhr('https://selfserve.apis.rogersbank.com/corebank/v1/account/99999/customer/11111/detail', {
        Authorization: 'Bearer other-token',
        DeviceId: 'other-device',
      });

      expect(getRogersBankCredentials()).toEqual(expect.objectContaining(CAPTURED));
    });

    test('follows the account of the latest fully authenticated request', () => {
      installRogersBankNetworkHooks();
      sendPageXhr(ACCOUNT_DETAIL_URL);

      sendPageXhr('https://selfserve.apis.rogersbank.com/corebank/v1/account/99999/customer/67890/detail', {
        ...PAGE_HEADERS,
        AccountId: 'encoded-other-account',
      });

      expect(getRogersBankCredentials()).toEqual(
        expect.objectContaining({
          accountId: '99999',
          accountIdEncoded: 'encoded-other-account',
          customerId: CAPTURED.customerId,
        }),
      );
    });

    test('ignores requests to other hosts that carry the same headers', () => {
      installRogersBankNetworkHooks();

      sendPageXhr('https://selfserve.rogersbank.com/corebank/v1/account/1/customer/2/detail');
      sendPageXhr('https://example.com/selfserve.apis.rogersbank.com/corebank/v1/account/1/customer/2/detail');

      expect(getRogersBankCredentials().authToken).toBeNull();
      expect(observedRequestLogs()).toHaveLength(0);
    });

    test('does not carry headers over when the page reuses an XHR object', () => {
      installRogersBankNetworkHooks();
      const xhr = new XMLHttpRequest();
      xhr.open('GET', 'https://example.com/other');
      Object.entries(PAGE_HEADERS).forEach(([name, value]) => xhr.setRequestHeader(name, value));
      xhr.send(null);

      xhr.open('GET', PROFILE_URL);
      xhr.send(null);

      expect(getRogersBankCredentials().authToken).toBeNull();
    });

    test('captures from fetch called with a Request object', async () => {
      installRogersBankNetworkHooks();

      await globalThis.fetch({ url: ACCOUNT_DETAIL_URL, method: 'GET', headers: new Headers(PAGE_HEADERS) });

      expect(checkRogersBankAuth().authenticated).toBe(true);
    });

    test('captures from fetch called with a URL and an array of headers', async () => {
      installRogersBankNetworkHooks();

      await globalThis.fetch(new URL(ACCOUNT_DETAIL_URL), { headers: Object.entries(PAGE_HEADERS) });

      expect(getRogersBankCredentials()).toEqual(expect.objectContaining(CAPTURED));
    });

    test('notifies listeners only when a captured value changes', () => {
      installRogersBankNetworkHooks();

      sendPageXhr(ACCOUNT_DETAIL_URL);
      sendPageXhr(ACCOUNT_DETAIL_URL);
      sendPageXhr(TRANSACTIONS_URL);

      expect(listener).toHaveBeenCalledTimes(1);
    });

    test('keeps sending the page request when capture itself fails', () => {
      const sendSpy = vi.spyOn(XMLHttpRequest.prototype, 'send');
      installRogersBankNetworkHooks();
      debugLog.mockImplementationOnce(() => {
        throw new Error('logging failed');
      });

      expect(() => sendPageXhr(ACCOUNT_DETAIL_URL)).not.toThrow();
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('installRogersBankNetworkHooks', () => {
    test('installs the hooks once, however often it is called', () => {
      installRogersBankNetworkHooks();
      const wrappedSend = XMLHttpRequest.prototype.send;
      const wrappedFetch = globalThis.fetch;

      installRogersBankNetworkHooks();
      sendPageXhr(ACCOUNT_DETAIL_URL);

      expect(XMLHttpRequest.prototype.send).toBe(wrappedSend);
      expect(globalThis.fetch).toBe(wrappedFetch);
      expect(observedRequestLogs()).toHaveLength(1);
    });

    test('shows no toast when capture happens before the page has a body', () => {
      const { body } = document;
      body.remove();
      try {
        installRogersBankNetworkHooks();
        sendPageXhr(ACCOUNT_DETAIL_URL);
      } finally {
        document.documentElement.appendChild(body);
      }

      expect(checkRogersBankAuth().authenticated).toBe(true);
      expect(toast.show).not.toHaveBeenCalled();
    });
  });

  describe('debug diagnostics', () => {
    let performanceNow;

    beforeEach(() => {
      // Keep log output deterministic, so it can't contain an ID by chance
      performanceNow = vi.spyOn(performance, 'now').mockReturnValue(42);
    });

    afterEach(() => {
      performanceNow.mockRestore();
      delete performance.getEntriesByType;
    });

    test('logs each Rogers Bank request with its endpoint, header names and capture result', () => {
      installRogersBankNetworkHooks();

      sendPageXhr(PROFILE_URL);
      sendPageXhr(`${ACCOUNT_DETAIL_URL}?fromDate=2026-01-01`, {});

      expect(observedRequestLogs()).toEqual([
        {
          via: 'xhr',
          method: 'GET',
          endpoint: '/corebank/v1/profile',
          headerNames: ['authorization', 'accountid', 'customerid', 'deviceid'],
          captured: ['authToken', 'accountIdEncoded', 'customerIdEncoded', 'deviceId'],
          missing: ['accountId', 'customerId'],
          connected: false,
        },
        {
          via: 'xhr',
          method: 'GET',
          endpoint: '/corebank/v1/account/{id}/customer/{id}/detail',
          headerNames: [],
          captured: ['accountId', 'customerId'],
          missing: [],
          connected: true,
        },
      ]);
      expect(debugLog).toHaveBeenCalledWith(
        '[rogersbank] Credentials captured from /corebank/v1/account/{id}/customer/{id}/detail; connected (held in memory only)',
      );
    });

    test('replaces ID-like path segments in logged endpoints', () => {
      installRogersBankNetworkHooks();

      sendPageXhr('https://selfserve.apis.rogersbank.com/corebank/v1/statements/202601', {});
      sendPageXhr(`${REGENERATE_TOKEN_URL}abcdefghijklmnopqrstuvwxyz`, {}, 'POST');

      expect(observedRequestLogs().map(({ endpoint }) => endpoint)).toEqual([
        '/corebank/v1/statements/{value}',
        '/authenticate/v1/authenticate/regeneratetoken/{value}',
      ]);
    });

    test('never logs a credential value', async () => {
      installRogersBankNetworkHooks();
      sendPageXhr(ACCOUNT_DETAIL_URL);
      await globalThis.fetch(TRANSACTIONS_URL, {
        headers: new Headers({ ...PAGE_HEADERS, Authorization: 'Bearer rotated-token' }),
      });
      const regen = sendPageXhr(REGENERATE_TOKEN_URL, {}, 'POST');
      regen.responseHeaders.Accesstoken = 'Bearer refreshed-token';
      regen.listeners.load.call(regen);

      expectNoCredentialsInCalls(debugLog, [ACCOUNT_ID, CUSTOMER_ID, 'rotated-token', 'refreshed-token']);
      expectNoCredentialsInCalls(toast.show, [ACCOUNT_ID, CUSTOMER_ID, 'rotated-token', 'refreshed-token']);
    });

    test('reports Rogers Bank requests that completed before the hooks were installed', () => {
      performance.getEntriesByType = vi.fn(() => [
        { name: `${ACCOUNT_DETAIL_URL}?fromDate=2026-01-01` },
        { name: 'https://selfserve.rogersbank.com/main.js' },
        { name: PROFILE_URL },
      ]);

      installRogersBankNetworkHooks();

      expect(performance.getEntriesByType).toHaveBeenCalledWith('resource');
      expect(debugLog).toHaveBeenCalledWith(
        '[rogersbank] Rogers Bank API requests completed before the network hooks were installed (not captured):',
        { count: 2, endpoints: ['/corebank/v1/account/{id}/customer/{id}/detail', '/corebank/v1/profile'] },
      );
      expect(debugLog).toHaveBeenCalledWith(
        '[rogersbank] Network hooks installed:',
        expect.objectContaining({
          xhr: true,
          fetch: true,
          readyState: 'complete',
          msSincePageStart: 42,
        }),
      );
    });
  });

  describe('clearRogersBankCredentials', () => {
    test('clears the in-memory credentials and notifies listeners', () => {
      installRogersBankNetworkHooks();
      sendPageXhr(TRANSACTIONS_URL);
      listener.mockClear();

      clearRogersBankCredentials();

      expect(checkRogersBankAuth().authenticated).toBe(false);
      expect(getRogersBankCredentials().authToken).toBeNull();
      expect(listener).toHaveBeenCalledTimes(1);
    });
  });

  describe('describeEndpoint', () => {
    test('reports an unparseable URL', () => {
      const originalUrl = globalThis.URL;
      globalThis.URL = function ThrowingURL() {
        throw new TypeError('bad');
      };
      try {
        expect(describeEndpoint('anything')).toBe('(unparseable URL)');
      } finally {
        globalThis.URL = originalUrl;
      }
    });
  });
});
