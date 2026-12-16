/**
 * Webull Canada authentication helper.
 *
 * Reads active session tokens directly from `document.cookie` (`web_lt`,
 * `web_did`) and `sessionStorage` (`trade.tk`, base64-encoded JSON) on
 * `https://www.webull.ca` when needed. Nothing is written to or cached in
 * userscript storage (ADR-010).
 *
 * @module integrations/webull/source/auth
 */

export interface WebullCredentials {
  accessToken: string;
  deviceId: string;
  tradeToken: string | null;
}

const ACCESS_TOKEN_COOKIE = 'web_lt';
const DEVICE_ID_COOKIE = 'web_did';
const TRADE_TOKEN_STORAGE_KEY = 'trade.tk';

/**
 * Read a single cookie value by name from `document.cookie`.
 *
 * @param name - Cookie name
 * @returns Trimmed cookie value, or null when absent
 */
function readCookie(name: string): string | null {
  if (typeof document === 'undefined' || !document.cookie) {
    return null;
  }
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key === name) {
      const val = part.slice(eqIndex + 1).trim();
      return val.length > 0 ? decodeURIComponent(val) : null;
    }
  }
  return null;
}

/**
 * Decode Webull's `trade.tk` value from `sessionStorage` (base64-encoded JSON string).
 *
 * @returns Trade token string, or null when missing or unreadable
 */
function readTradeToken(): string | null {
  if (typeof window === 'undefined' || !window.sessionStorage) {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(TRADE_TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const decoded = window.atob(raw);
    const parsed = JSON.parse(decoded);
    return typeof parsed === 'string' && parsed.trim().length > 0 ? parsed.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Read current Webull Canada credentials from cookies and `sessionStorage`.
 *
 * @returns Credentials object when both `web_lt` and `web_did` are present, or null
 */
export function readWebullCredentials(): WebullCredentials | null {
  const accessToken = readCookie(ACCESS_TOKEN_COOKIE);
  const deviceId = readCookie(DEVICE_ID_COOKIE);
  if (!accessToken || !deviceId) {
    return null;
  }
  return {
    accessToken,
    deviceId,
    tradeToken: readTradeToken(),
  };
}

/**
 * Create the Webull Canada auth handler for the integration registry.
 *
 * @returns IntegrationAuth implementation
 */
export function createAuth() {
  return {
    checkStatus(): { authenticated: boolean } {
      const creds = readWebullCredentials();
      return { authenticated: Boolean(creds?.accessToken && creds?.deviceId) };
    },
    getCredentials(): Record<string, unknown> | null {
      const creds = readWebullCredentials();
      return creds ? { ...creds } : null;
    },
    clearCredentials(): void {
      // Credentials live in Webull's own cookies and sessionStorage and are read-only.
    },
    pollingInterval: null,
  };
}

export default { createAuth, readWebullCredentials };
