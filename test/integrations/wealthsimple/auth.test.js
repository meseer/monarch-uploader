/**
 * Tests for Wealthsimple authentication read from the page's OAuth cookie.
 *
 * The access token is read from the non-HttpOnly `_oauth2_access_v2` cookie
 * whenever it is needed and is never stored (ADR-010). Covers:
 * - checkAuth reading the cookie on demand, with no cached or stored copy
 * - nothing about Wealthsimple auth reaching userscript or page storage
 * - setupTokenMonitoring publishing changes to its listeners, once
 * - a 401 marking the token rejected until the cookie value changes
 *
 * Module state (the monitoring timer and the rejected cookie value) lives for
 * the page, so each test loads a fresh copy of the module.
 */

import {
  OAUTH_COOKIE_NAME,
  buildOAuthCookieValue,
  setWealthsimpleAuthCookie,
  clearWealthsimpleAuthCookie,
  useInMemoryGmStorage,
} from '../../helpers/wealthsimpleAuthCookie';

vi.mock('../../../src/core/utils', async () => ({
  ...await vi.importActual('../../../src/core/utils'),
  debugLog: vi.fn(),
}));

Object.defineProperty(document, 'cookie', {
  writable: true,
  value: '',
});

const ONE_HOUR_MS = 3600000;

/**
 * Load a fresh copy of the Wealthsimple API module with a listener
 */
async function loadFreshModule() {
  vi.resetModules();
  const api = {
    ...await import('../../../src/integrations/wealthsimple/source/auth'),
    ...await import('../../../src/integrations/wealthsimple/source/graphql'),
  };
  const { debugLog } = await import('../../../src/core/utils');
  // Records what a listener sees at each change, as the UI would
  const published = vi.fn();
  const auth = api.createAuth();
  auth.onStatusChange(() => published(auth.checkStatus()));
  return { api, auth, published, debugLog };
}

/** Make GM_xmlhttpRequest answer every request with the given status */
function respondWith(status, body = { data: {} }) {
  GM_xmlhttpRequest.mockImplementation(({ onload }) => {
    onload({ status, responseText: JSON.stringify(body) });
  });
}

/** The bearer token of the nth request (0-based) */
function bearerOfRequest(index) {
  return GM_xmlhttpRequest.mock.calls[index][0].headers.authorization;
}

describe('Wealthsimple auth read from the OAuth cookie', () => {
  let store;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    clearWealthsimpleAuthCookie();
    store = useInMemoryGmStorage();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  describe('checkAuth reads the cookie on demand', () => {
    it('is not authenticated when the page has no OAuth cookie', async () => {
      const { api } = await loadFreshModule();

      expect(api.checkAuth()).toEqual({
        authenticated: false,
        token: null,
        identityId: null,
        expiresAt: null,
      });
    });

    it('returns the token, identity, expiry and profiles from the cookie', async () => {
      const expiresAt = new Date(Date.now() + ONE_HOUR_MS).toISOString();
      setWealthsimpleAuthCookie({
        accessToken: 'cookie-token',
        identityId: 'identity-abc',
        expiresAt,
        investProfile: 'invest-456',
        tradeProfile: 'trade-789',
      });
      const { api } = await loadFreshModule();

      expect(api.checkAuth()).toEqual({
        authenticated: true,
        token: 'cookie-token',
        identityId: 'identity-abc',
        expiresAt,
        investProfile: 'invest-456',
        tradeProfile: 'trade-789',
      });
    });

    it('defaults missing profiles to null', async () => {
      setWealthsimpleAuthCookie();
      const { api } = await loadFreshModule();

      const status = api.checkAuth();

      expect(status.investProfile).toBeNull();
      expect(status.tradeProfile).toBeNull();
    });

    it('re-reads the cookie on every call, with no cached copy', async () => {
      const { api } = await loadFreshModule();
      setWealthsimpleAuthCookie({ accessToken: 'first-token' });
      expect(api.checkAuth().token).toBe('first-token');

      // The page refreshes its token
      setWealthsimpleAuthCookie({ accessToken: 'refreshed-token' });
      expect(api.checkAuth().token).toBe('refreshed-token');

      // The user signs out
      clearWealthsimpleAuthCookie();
      expect(api.checkAuth().authenticated).toBe(false);
    });

    it('finds the cookie among other cookies and ignores look-alike names', async () => {
      const value = buildOAuthCookieValue({ accessToken: 'real-token' });
      document.cookie = `x${OAUTH_COOKIE_NAME}=${buildOAuthCookieValue({ accessToken: 'decoy' })}; `
        + `theme=dark; ${OAUTH_COOKIE_NAME}=${value}; other=1`;
      const { api } = await loadFreshModule();

      expect(api.checkAuth().token).toBe('real-token');
    });

    it('reports an expired token as expired, without the token', async () => {
      const expiresAt = new Date(Date.now() - 1000).toISOString();
      setWealthsimpleAuthCookie({ expiresAt });
      const { api } = await loadFreshModule();

      expect(api.checkAuth()).toEqual({
        authenticated: false,
        token: null,
        identityId: null,
        expiresAt,
        expired: true,
      });
    });

    it('is not authenticated when the cookie has no access token', async () => {
      setWealthsimpleAuthCookie({ accessToken: '' });
      const { api } = await loadFreshModule();

      expect(api.checkAuth().authenticated).toBe(false);
    });

    it('treats a malformed cookie as signed out and does not log its contents', async () => {
      document.cookie = `${OAUTH_COOKIE_NAME}=secret-fragment-not-json`;
      const { api, debugLog } = await loadFreshModule();

      expect(api.checkAuth().authenticated).toBe(false);
      expect(JSON.stringify(debugLog.mock.calls)).not.toContain('secret-fragment');
    });

    it('ignores a token an older version left in wealthsimple_config', async () => {
      store.set('wealthsimple_config', JSON.stringify({
        auth: {
          accessToken: 'stored-token',
          identityId: 'identity-123',
          expiresAt: new Date(Date.now() + ONE_HOUR_MS).toISOString(),
        },
      }));
      const { api } = await loadFreshModule();

      expect(api.checkAuth().authenticated).toBe(false);
    });

    it('sends the token from the current cookie with each request', async () => {
      respondWith(200);
      const { api } = await loadFreshModule();

      setWealthsimpleAuthCookie({ accessToken: 'first-token' });
      await api.makeGraphQLQuery('TestQuery', 'query { test }', {});
      setWealthsimpleAuthCookie({ accessToken: 'refreshed-token' });
      await api.makeGraphQLQuery('TestQuery', 'query { test }', {});

      expect(bearerOfRequest(0)).toBe('Bearer first-token');
      expect(bearerOfRequest(1)).toBe('Bearer refreshed-token');
    });
  });

  describe('nothing about Wealthsimple auth is written anywhere', () => {
    it('leaves userscript storage, page storage and cookies untouched', async () => {
      const cookieValue = setWealthsimpleAuthCookie({ accessToken: 'secret-access-token' });
      const cookieBefore = document.cookie;
      // jsdom's localStorage uses Storage.prototype; test/setup.js replaces
      // sessionStorage with a mock whose setItem is already a jest.fn
      const localSetItem = vi.spyOn(Storage.prototype, 'setItem');
      const { api } = await loadFreshModule();

      api.setupTokenMonitoring();
      vi.advanceTimersByTime(5000);
      api.checkAuth();
      respondWith(200);
      await api.makeGraphQLQuery('TestQuery', 'query { test }', {});
      respondWith(401);
      await expect(api.makeGraphQLQuery('TestQuery', 'query { test }', {})).rejects.toThrow();
      vi.advanceTimersByTime(5000);

      expect(store.size).toBe(0);
      expect(GM_setValue).not.toHaveBeenCalled();
      expect(GM_deleteValue).not.toHaveBeenCalled();
      expect(localSetItem).not.toHaveBeenCalled();
      expect(sessionStorage.setItem).not.toHaveBeenCalled();
      expect(document.cookie).toBe(cookieBefore);
      expect(document.cookie).toContain(cookieValue);
      localSetItem.mockRestore();
    });
  });

  describe('setupTokenMonitoring', () => {
    it('publishes the current status at once, without the token', async () => {
      const expiresAt = new Date(Date.now() + ONE_HOUR_MS).toISOString();
      setWealthsimpleAuthCookie({ accessToken: 'secret-access-token', identityId: 'identity-abc', expiresAt });
      const { api, published } = await loadFreshModule();

      api.setupTokenMonitoring();

      expect(published).toHaveBeenCalledTimes(1);
      expect(published).toHaveBeenCalledWith({
        authenticated: true,
        expiresAt,
        expired: undefined,
      });
      expect(JSON.stringify(published.mock.calls)).not.toContain('secret-access-token');
    });

    it('does not publish again while nothing changes', async () => {
      setWealthsimpleAuthCookie();
      const { api, published } = await loadFreshModule();

      api.setupTokenMonitoring();
      vi.advanceTimersByTime(30000);

      expect(published).toHaveBeenCalledTimes(1);
    });

    it('publishes when the user signs in, the token is refreshed, and the user signs out', async () => {
      const { api, published } = await loadFreshModule();
      api.setupTokenMonitoring();
      expect(published).toHaveBeenLastCalledWith(expect.objectContaining({ authenticated: false }));

      const firstExpiry = new Date(Date.now() + ONE_HOUR_MS).toISOString();
      setWealthsimpleAuthCookie({ expiresAt: firstExpiry });
      vi.advanceTimersByTime(1000);
      expect(published).toHaveBeenLastCalledWith(
        expect.objectContaining({ authenticated: true, expiresAt: firstExpiry }),
      );

      const refreshedExpiry = new Date(Date.now() + 2 * ONE_HOUR_MS).toISOString();
      setWealthsimpleAuthCookie({ expiresAt: refreshedExpiry });
      vi.advanceTimersByTime(1000);
      expect(published).toHaveBeenLastCalledWith(
        expect.objectContaining({ authenticated: true, expiresAt: refreshedExpiry }),
      );

      clearWealthsimpleAuthCookie();
      vi.advanceTimersByTime(1000);
      expect(published).toHaveBeenLastCalledWith(expect.objectContaining({ authenticated: false }));
      expect(published).toHaveBeenCalledTimes(4);
    });

    it('publishes when the token expires while the page is open', async () => {
      setWealthsimpleAuthCookie({ expiresAt: new Date(Date.now() + 5000).toISOString() });
      const { api, published } = await loadFreshModule();
      api.setupTokenMonitoring();
      expect(published).toHaveBeenLastCalledWith(
        expect.objectContaining({ authenticated: true }),
      );

      vi.advanceTimersByTime(6000);

      expect(published).toHaveBeenLastCalledWith(expect.objectContaining({ authenticated: false }));
    });

    it('re-checks the cookie when the tab becomes visible again', async () => {
      const { api, published } = await loadFreshModule();
      api.setupTokenMonitoring();
      setWealthsimpleAuthCookie();

      document.dispatchEvent(new Event('visibilitychange'));

      expect(published).toHaveBeenLastCalledWith(
        expect.objectContaining({ authenticated: true }),
      );
    });

    it('starts only once when called again', async () => {
      const setIntervalSpy = vi.spyOn(global, 'setInterval');
      setWealthsimpleAuthCookie();
      const { api, published } = await loadFreshModule();

      api.setupTokenMonitoring();
      api.setupTokenMonitoring();

      expect(setIntervalSpy).toHaveBeenCalledTimes(1);
      expect(published).toHaveBeenCalledTimes(1);
      setIntervalSpy.mockRestore();
    });

    it('keeps polling when a state listener throws', async () => {
      const { api, published } = await loadFreshModule();
      published.mockImplementationOnce(() => {
        throw new Error('listener failed');
      });

      expect(() => api.setupTokenMonitoring()).not.toThrow();
      setWealthsimpleAuthCookie();
      vi.advanceTimersByTime(1000);

      expect(published).toHaveBeenLastCalledWith(
        expect.objectContaining({ authenticated: true }),
      );
    });
  });

  describe('createAuth', () => {
    it('reports the credentials as managed by the page, never the token', async () => {
      const { auth } = await loadFreshModule();
      expect(auth.getCredentials()).toBeNull();

      setWealthsimpleAuthCookie({ accessToken: 'secret-access-token' });
      expect(auth.getCredentials()).toEqual({ autoManaged: true });
      expect(JSON.stringify(auth.checkStatus())).not.toContain('secret-access-token');
      expect(() => auth.clearCredentials()).not.toThrow();
      expect(auth.getCredentials()).toEqual({ autoManaged: true });
    });

    it('stops telling a listener that was removed', async () => {
      const { api, auth } = await loadFreshModule();
      const listener = vi.fn();
      const remove = auth.onStatusChange(listener);
      auth.setupMonitoring();
      remove();
      const calls = listener.mock.calls.length;

      setWealthsimpleAuthCookie();
      vi.advanceTimersByTime(1000);

      expect(api.checkAuth().authenticated).toBe(true);
      expect(listener).toHaveBeenCalledTimes(calls);
    });
  });

  describe('a 401 marks the token rejected until the cookie changes', () => {
    it('stops using the rejected token and publishes the signed-out state', async () => {
      setWealthsimpleAuthCookie({ accessToken: 'rejected-token' });
      respondWith(401);
      const { api, published } = await loadFreshModule();

      await expect(api.makeGraphQLQuery('TestQuery', 'query { test }', {}))
        .rejects.toThrow('Auth token expired. Please refresh the page.');

      expect(api.checkAuth()).toEqual(expect.objectContaining({ authenticated: false, token: null, expired: true }));
      expect(published).toHaveBeenLastCalledWith(expect.objectContaining({ authenticated: false }));

      // The same cookie is not sent again
      await expect(api.makeGraphQLQuery('TestQuery', 'query { test }', {}))
        .rejects.toThrow('Wealthsimple auth token not found');
      expect(GM_xmlhttpRequest).toHaveBeenCalledTimes(1);
    });

    it('uses the token again once the page writes a new cookie value', async () => {
      setWealthsimpleAuthCookie({ accessToken: 'rejected-token' });
      respondWith(401);
      const { api } = await loadFreshModule();
      await expect(api.makeGraphQLQuery('TestQuery', 'query { test }', {})).rejects.toThrow();

      setWealthsimpleAuthCookie({ accessToken: 'refreshed-token' });
      respondWith(200);

      expect(api.checkAuth()).toEqual(expect.objectContaining({ authenticated: true, token: 'refreshed-token' }));
      await api.makeGraphQLQuery('TestQuery', 'query { test }', {});
      expect(bearerOfRequest(1)).toBe('Bearer refreshed-token');
    });

    it('lets monitoring publish the refreshed token after a rejection', async () => {
      setWealthsimpleAuthCookie({ accessToken: 'rejected-token' });
      respondWith(401);
      const { api, published } = await loadFreshModule();
      api.setupTokenMonitoring();
      await expect(api.makeGraphQLQuery('TestQuery', 'query { test }', {})).rejects.toThrow();
      vi.advanceTimersByTime(3000);
      expect(published).toHaveBeenLastCalledWith(expect.objectContaining({ authenticated: false }));

      setWealthsimpleAuthCookie({ accessToken: 'refreshed-token' });
      vi.advanceTimersByTime(1000);

      expect(published).toHaveBeenLastCalledWith(
        expect.objectContaining({ authenticated: true }),
      );
    });

    it('rejects only the cookie the request was sent with', async () => {
      setWealthsimpleAuthCookie({ accessToken: 'old-token' });
      let deliverResponse;
      GM_xmlhttpRequest.mockImplementation(({ onload }) => {
        deliverResponse = onload;
      });
      const { api } = await loadFreshModule();

      const request = api.makeGraphQLQuery('TestQuery', 'query { test }', {});
      // Handled below; this only stops an early failure leaving it unhandled
      request.catch(() => {});
      // The page refreshes its token while the request is in flight
      setWealthsimpleAuthCookie({ accessToken: 'new-token' });
      deliverResponse({ status: 401, responseText: '' });
      await expect(request).rejects.toThrow('Auth token expired');

      expect(api.checkAuth()).toEqual(expect.objectContaining({ authenticated: true, token: 'new-token' }));
    });
  });
});
