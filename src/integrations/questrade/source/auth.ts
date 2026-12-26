/**
 * Questrade authentication helper.
 *
 * The site's OIDC library keeps several tokens in the page's `sessionStorage`,
 * each for a different set of scopes. The right one is read when a request
 * needs it; nothing is stored or cached (ADR-010).
 *
 * @module integrations/questrade/source/auth
 */

import { debugLog } from '../../../core/utils';
import type { IntegrationAuth } from '../../types';

const TOKEN_KEY_PREFIX = 'oidc.user:https://login.questrade.com/';

/** Scopes the uploader needs on every sync */
export const SCOPES = {
  ACCOUNTS: 'brokerage.accounts.read',
  BALANCES: 'brokerage.balances.all',
  TRANSACTIONS: 'brokerage.account-transactions.read',
  ORDERS: 'brokerage.orders.all',
  POSITIONS: 'brokerage.positions.read',
} as const;

/** Right after login the page may not have written the token yet */
const RETRY_DELAYS_MS = [250, 500, 1000, 2000, 3000];

interface OidcEntry {
  access_token?: string;
  scope?: string;
  /** Unix time in seconds */
  expires_at?: number;
}

/**
 * Read the `Authorization` header value for a scope from the page.
 *
 * @param scope - Scope the request needs
 * @returns Header value of the longest-lived valid token, or null
 */
export function readAuthorization(scope: string): string | null {
  let best: OidcEntry | null = null;
  for (let i = 0; i < sessionStorage.length; i += 1) {
    const key = sessionStorage.key(i);
    if (!key?.startsWith(TOKEN_KEY_PREFIX)) continue;
    try {
      const entry = JSON.parse(sessionStorage.getItem(key) || '{}') as OidcEntry;
      const isUsable =
        Boolean(entry.access_token) &&
        (entry.scope || '').split(' ').includes(scope) &&
        (entry.expires_at ?? 0) * 1000 > Date.now();
      if (isUsable && (entry.expires_at ?? 0) > (best?.expires_at ?? 0)) best = entry;
    } catch {
      debugLog('[Questrade] Skipping an unreadable session entry');
    }
  }
  if (!best?.access_token) return null;
  return /^bearer /i.test(best.access_token) ? best.access_token : `Bearer ${best.access_token}`;
}

/**
 * Like `readAuthorization`, but waits a few seconds for the token to appear.
 *
 * @param scope - Scope the request needs
 * @returns Header value, or null when none appeared
 */
export async function waitForAuthorization(scope: string): Promise<string | null> {
  let authorization = readAuthorization(scope);
  for (const delay of RETRY_DELAYS_MS) {
    if (authorization) break;
    await new Promise((resolve) => {
      setTimeout(resolve, delay);
    });
    authorization = readAuthorization(scope);
  }
  return authorization;
}

/**
 * Create the Questrade auth handler.
 *
 * @returns Auth handler that reads the page's session on demand
 */
export function createAuth(): IntegrationAuth {
  return {
    setupMonitoring() {
      // Nothing to monitor: the token is read when needed.
    },
    checkStatus() {
      return { authenticated: readAuthorization(SCOPES.ACCOUNTS) !== null };
    },
    getCredentials() {
      return readAuthorization(SCOPES.ACCOUNTS) ? { autoManaged: true } : null;
    },
    clearCredentials() {
      // Nothing is stored, so there is nothing to clear.
    },
    pollingInterval: null,
  };
}

export default { createAuth };
