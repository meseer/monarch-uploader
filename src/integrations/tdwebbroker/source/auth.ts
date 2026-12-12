/**
 * TD WebBroker authentication helper.
 *
 * The session lives in HttpOnly cookies on `webbroker.td.com`, which the
 * browser attaches to every request, so no token is read, captured or stored
 * (ADR-010). Real connectivity is probed by the UI manager through
 * `api.checkConnection()`.
 *
 * @module integrations/tdwebbroker/source/auth
 */

import type { IntegrationAuth } from '../../types';

/**
 * Create the TD WebBroker auth handler.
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
