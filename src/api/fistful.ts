/**
 * Fistful API client: who this browser is connected to.
 *
 * Authentication is a cookie that fistful.app sets when the user connects this
 * browser there. It is HttpOnly and good only for what the uploader keeps on
 * Fistful, and GM_xmlhttpRequest attaches it from the browser's cookie jar, so
 * the script never sees or stores it (ADR-010, ADR-012).
 */

import { API } from '../core/config';
import { createGMHttpClient, type HttpResponse } from '../core/httpClient';

const CONNECTION_URL = `${API.FISTFUL_URL}/uploader/v1/connection`;

export interface FistfulConnection {
  /** Name of the person who signed in, as Google gave it to Fistful */
  personName: string;
  /** Name the user gave this browser on fistful.app */
  browserLabel: string;
  /** ISO timestamp after which the user has to connect again */
  expiresAt: string;
}

interface ConnectionResponse {
  person: { name: string };
  browser: { id: string; label: string; expiresAt: string };
}

/**
 * Whether Fistful itself said this browser is not connected. Anything else
 * with a 401 (a proxy, a captive portal) says nothing about the connection.
 */
function isSignedOut(response: HttpResponse): boolean {
  if (response.status !== 401) return false;
  try {
    return (JSON.parse(response.responseText) as { type?: string }).type === 'signed_out';
  } catch {
    return false;
  }
}

/**
 * Ask Fistful who this browser is connected to
 * @returns The connection, or null when this browser is not connected
 */
export async function fetchFistfulConnection(): Promise<FistfulConnection | null> {
  const response = await createGMHttpClient().request({ method: 'GET', url: CONNECTION_URL });
  if (isSignedOut(response)) return null;
  if (response.status !== 200) {
    throw new Error(`Fistful connection check failed with status ${response.status}`);
  }

  let body: Partial<ConnectionResponse>;
  try {
    body = JSON.parse(response.responseText);
  } catch {
    throw new Error('Fistful connection check returned something other than JSON');
  }
  if (!body.person || !body.browser) {
    throw new Error('Fistful connection check returned an unexpected answer');
  }
  return {
    personName: body.person.name,
    browserLabel: body.browser.label,
    expiresAt: body.browser.expiresAt,
  };
}

/**
 * End this browser's connection on Fistful. Succeeds when there was none.
 */
export async function deleteFistfulConnection(): Promise<void> {
  const response = await createGMHttpClient().request({ method: 'DELETE', url: CONNECTION_URL });
  if (response.status === 204 || isSignedOut(response)) return;
  throw new Error(`Fistful disconnect failed with status ${response.status}`);
}
