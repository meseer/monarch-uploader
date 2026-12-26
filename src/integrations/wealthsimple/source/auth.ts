/**
 * Wealthsimple sign-in, read from the page's own cookie
 */

import { debugLog } from '../../../core/utils';
import type { IntegrationAuth } from '../../types';

interface WealthsimpleTokenData {
  accessToken: string;
  identityId: string;
  expiresAt: string;
  investProfile?: string | null;
  tradeProfile?: string | null;
}

export interface WealthsimpleAuthStatus {
  authenticated: boolean;
  token?: string | null;
  identityId?: string | null;
  expiresAt?: string | null;
  expired?: boolean;
  investProfile?: string | null;
  tradeProfile?: string | null;
}

// ── Auth: read on demand from the page's OAuth cookie ───────────────────────
//
// Wealthsimple's web app keeps its OAuth access token in the non-HttpOnly
// `_oauth2_access_v2` cookie. The token is read from that cookie every time it
// is needed and is never written anywhere: not to GM storage, not to
// `wealthsimple_config`, not to the page's storage (ADR-010). The only state
// below is held in memory for the current page.

const OAUTH_COOKIE_NAME = '_oauth2_access_v2';

/** How often token monitoring re-reads the cookie to publish changes */
const TOKEN_POLL_INTERVAL_MS = 1000;

const NOT_AUTHENTICATED: Readonly<WealthsimpleAuthStatus> = {
  authenticated: false,
  token: null,
  identityId: null,
  expiresAt: null,
};

/**
 * Raw cookie value whose token Wealthsimple rejected with a 401. That token is
 * treated as unusable until the page writes a different cookie value.
 */
let rejectedCookieValue: string | null = null;

/** Auth status together with the raw cookie value it was read from */
interface CookieAuth {
  cookieValue: string | null;
  status: WealthsimpleAuthStatus;
}

/**
 * Read the raw (still URI-encoded) value of the Wealthsimple OAuth cookie
 * @returns Raw cookie value, or null when the cookie is absent
 */
function readOAuthCookieValue(): string | null {
  const prefix = `${OAUTH_COOKIE_NAME}=`;
  const cookie = document.cookie
    .split(';')
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(prefix));
  return cookie ? cookie.slice(prefix.length) : null;
}

/**
 * Parse the OAuth cookie value into token data
 * @param cookieValue - Raw cookie value
 * @returns Token data, or null when the value is malformed or incomplete
 */
function parseOAuthCookieValue(cookieValue: string): WealthsimpleTokenData | null {
  try {
    const tokenData = JSON.parse(decodeURIComponent(cookieValue));
    if (!tokenData?.access_token || !tokenData?.identity_canonical_id) {
      debugLog('Wealthsimple OAuth cookie has no access token or identity');
      return null;
    }

    return {
      accessToken: tokenData.access_token,
      identityId: tokenData.identity_canonical_id,
      expiresAt: tokenData.expires_at,
      investProfile: tokenData.profiles?.invest?.default || null,
      tradeProfile: tokenData.profiles?.trade?.default || null,
    };
  } catch {
    // The parse error itself is not logged: its message can quote the cookie,
    // which holds the access token.
    debugLog('Could not parse the Wealthsimple OAuth cookie');
    return null;
  }
}

/**
 * Check if token is expired
 * @param expiresAt - ISO timestamp
 * @returns True if expired
 */
function isTokenExpired(expiresAt: string | undefined): boolean {
  if (!expiresAt) return true;

  try {
    const expiryTime = new Date(expiresAt).getTime();
    const currentTime = Date.now();
    return currentTime >= expiryTime;
  } catch (error) {
    debugLog('Error checking token expiration:', error);
    return true;
  }
}

/**
 * Read the auth status from the OAuth cookie. The raw cookie value is kept so
 * a 401 can be pinned to the exact token that was sent.
 */
export function readCookieAuth(): CookieAuth {
  const cookieValue = readOAuthCookieValue();
  const tokenData = cookieValue ? parseOAuthCookieValue(cookieValue) : null;

  if (!tokenData) {
    return { cookieValue, status: { ...NOT_AUTHENTICATED } };
  }

  // A token Wealthsimple rejected is reported like an expired one: the page
  // has to refresh its cookie before the token is usable again.
  if (cookieValue === rejectedCookieValue || isTokenExpired(tokenData.expiresAt)) {
    return {
      cookieValue,
      status: { ...NOT_AUTHENTICATED, expiresAt: tokenData.expiresAt, expired: true },
    };
  }

  return {
    cookieValue,
    status: {
      authenticated: true,
      token: tokenData.accessToken,
      identityId: tokenData.identityId,
      expiresAt: tokenData.expiresAt,
      investProfile: tokenData.investProfile,
      tradeProfile: tokenData.tradeProfile,
    },
  };
}

/**
 * Check if user is authenticated with Wealthsimple.
 * Reads the page's OAuth cookie on every call; nothing is cached or stored.
 * @returns Authentication status
 */
export function checkAuth(): WealthsimpleAuthStatus {
  return readCookieAuth().status;
}

/**
 * Token monitoring state (memory only)
 */
let tokenCheckIntervalId: ReturnType<typeof setInterval> | null = null;
let publishedAuthKey: string | null = null;
const listeners = new Set<() => void>();

/**
 * Tell the listeners when the cookie's auth status changed since the last time:
 * the user logged in or out, or the page refreshed or lost its token.
 */
function publishAuthState(): void {
  const { authenticated, identityId, expiresAt } = checkAuth();
  const key = JSON.stringify(authenticated ? { identityId, expiresAt } : null);
  if (key === publishedAuthKey) return;
  publishedAuthKey = key;
  listeners.forEach((listener) => listener());
}

/** Publish auth changes without letting a failure escape a timer or event, or hide why a request failed */
function publishAuthStateSafely(): void {
  try {
    publishAuthState();
  } catch (error) {
    debugLog('Error publishing Wealthsimple auth state:', error);
  }
}

/**
 * Mark the token in the given cookie value as rejected by Wealthsimple
 * @param cookieValue - Raw cookie value the rejected request was made with
 */
export function rejectToken(cookieValue: string | null): void {
  rejectedCookieValue = cookieValue;
  publishAuthStateSafely();
}

/** Re-check the cookie when the user returns to the tab */
function handleVisibilityChange(): void {
  if (document.visibilityState === 'visible') {
    publishAuthStateSafely();
  }
}

/**
 * Start telling the listeners about auth changes, by polling the OAuth cookie
 * and when the user returns to the tab. Nothing is written to storage. Safe to
 * call more than once: later calls are ignored.
 */
export function setupTokenMonitoring(): void {
  if (tokenCheckIntervalId !== null) {
    debugLog('Wealthsimple token monitoring already running');
    return;
  }

  publishAuthStateSafely();
  tokenCheckIntervalId = setInterval(publishAuthStateSafely, TOKEN_POLL_INTERVAL_MS);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  debugLog('Wealthsimple token monitoring initialized (cookie read on demand, nothing stored)');
}

/** The auth handler of the shared UI. It gives out no token: requests read it from the cookie. */
export function createAuth(): IntegrationAuth {
  return {
    setupMonitoring: setupTokenMonitoring,
    checkStatus() {
      const { authenticated, expiresAt, expired } = checkAuth();
      return { authenticated, expiresAt, expired };
    },
    getCredentials() {
      return checkAuth().authenticated ? { autoManaged: true } : null;
    },
    clearCredentials() {
      // Nothing is stored, so there is nothing to clear.
    },
    pollingInterval: null,
    onStatusChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
