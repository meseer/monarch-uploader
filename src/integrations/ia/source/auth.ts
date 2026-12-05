/**
 * iA Financial Group authentication helper.
 *
 * The portal session lives in HttpOnly cookies on `iac.secureweb.inalco.com`.
 * The browser attaches them to same-site requests and Tampermonkey's
 * `GM_xmlhttpRequest` attaches them to cross-origin ones, so no token is read,
 * captured or stored (ADR-010). Real connectivity is probed by the UI manager
 * through `api.getAccountsSummary()`.
 *
 * @module integrations/ia/source/auth
 */

import type { IntegrationAuth } from '../../types';

/**
 * Create the iA auth handler.
 *
 * @returns Auth handler that relies on browser-managed cookies
 */
export function createAuth(): IntegrationAuth {
  return {
    setupMonitoring() {
      // Nothing to monitor: no credential is captured.
    },
    checkStatus() {
      return { authenticated: true };
    },
    getCredentials() {
      return { autoManaged: true };
    },
    clearCredentials() {
      // Nothing is stored, so there is nothing to clear.
    },
    pollingInterval: null,
  };
}

export default { createAuth };
