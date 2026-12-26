/**
 * Canada Life authentication.
 *
 * The member portal is a Salesforce Experience Cloud (Aura) site. It keeps its
 * session token in the page's `localStorage` and sends it as the `aura.token`
 * form field. The token is read when a request needs it; nothing is stored or
 * cached (ADR-010).
 *
 * @module integrations/canadalife/source/auth
 */

import { debugLog } from '../../../core/utils';
import type { IntegrationAuth } from '../../types';

export const TOKEN_KEY = '$AuraClientService.token$siteforce:communityApp';

/** Right after login the page may not have written the token yet */
const RETRY_DELAYS_MS = [250, 500, 1000, 2000, 3000];

/** The page's current token, or null when there is none. */
export function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY)?.trim() || null;
  } catch (error) {
    debugLog('[Canada Life] Could not read the page storage:', (error as Error).message);
    return null;
  }
}

/** Like `readToken`, but waits a few seconds for the token to appear. */
export async function waitForToken(): Promise<string | null> {
  let token = readToken();
  for (const delay of RETRY_DELAYS_MS) {
    if (token) break;
    await new Promise((resolve) => {
      setTimeout(resolve, delay);
    });
    token = readToken();
  }
  return token;
}

/** Create the auth handler, which reads the page's session on demand. */
export function createAuth(): IntegrationAuth {
  return {
    setupMonitoring() {
      // Nothing to monitor: the token is read when needed.
    },
    checkStatus() {
      return { authenticated: readToken() !== null };
    },
    getCredentials() {
      return readToken() ? { autoManaged: true } : null;
    },
    clearCredentials() {
      // Nothing is stored, so there is nothing to clear.
    },
    pollingInterval: null,
  };
}

export default { createAuth };
