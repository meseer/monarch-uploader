/**
 * Rogers Bank Auth Module
 *
 * Rogers Bank sends its credentials only in the headers of the page's own API
 * requests, so they are captured from those requests and held in memory for
 * the current page (ADR-010, approach C). See `credentialCapture.ts`.
 *
 * `setupMonitoring()` installs the network hooks. src/index.ts calls it at
 * document-start, before the bank page makes its first request.
 *
 * @module integrations/rogersbank/source/auth
 */

import {
  installRogersBankNetworkHooks,
  checkRogersBankAuth,
  getRogersBankCredentials,
  clearRogersBankCredentials,
  onCredentialsChange,
  type RogersBankCredentials,
} from './credentialCapture';

/** Rogers Bank auth handler (the IntegrationAuth contract) */
export interface RogersBankAuth {
  setupMonitoring(): void;
  checkStatus(): { authenticated: boolean };
  getCredentials(): RogersBankCredentials | null;
  clearCredentials(): void;
  onStatusChange(listener: () => void): () => void;
  pollingInterval: null;
}

/**
 * Create the Rogers Bank auth handler.
 *
 * All instances share the credentials captured on this page: the network
 * hooks are installed once per page, whichever instance installs them.
 *
 * @returns Rogers Bank auth handler
 */
export function createAuth(): RogersBankAuth {
  return {
    setupMonitoring(): void {
      installRogersBankNetworkHooks();
    },

    checkStatus(): { authenticated: boolean } {
      return { authenticated: checkRogersBankAuth().authenticated };
    },

    /** The captured credentials, or null until all of them are captured */
    getCredentials(): RogersBankCredentials | null {
      return checkRogersBankAuth().authenticated ? getRogersBankCredentials() : null;
    },

    clearCredentials(): void {
      clearRogersBankCredentials();
    },

    onStatusChange(listener: () => void): () => void {
      return onCredentialsChange(listener);
    },

    // Event-driven: onStatusChange fires when the page's requests are captured
    pollingInterval: null,
  };
}

export default { createAuth };
