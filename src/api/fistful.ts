/**
 * Fistful API client: which household this browser is connected to.
 *
 * Authentication is a cookie that fistful.app sets when the user connects this
 * browser there. It is HttpOnly and upload-only, and GM_xmlhttpRequest attaches
 * it from the browser's cookie jar, so the script never sees or stores it
 * (ADR-010, ADR-011).
 */

import { API } from '../core/config';
import { createGMHttpClient, type HttpResponse } from '../core/httpClient';

const CONNECTION_URL = `${API.FISTFUL_URL}/upload/v1/connection`;

export interface FistfulConnection {
  /** Household that uploads from this browser go to */
  householdName: string;
  /** Name the user gave this browser on fistful.app */
  browserLabel: string;
  /** ISO timestamp after which the user has to connect again */
  expiresAt: string;
}

interface ConnectionResponse {
  household: { id: string; name: string };
  uploader: { id: string; label: string; expiresAt: string };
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
 * Ask Fistful which household this browser is connected to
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
  if (!body.household || !body.uploader) {
    throw new Error('Fistful connection check returned an unexpected answer');
  }
  return {
    householdName: body.household.name,
    browserLabel: body.uploader.label,
    expiresAt: body.uploader.expiresAt,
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
