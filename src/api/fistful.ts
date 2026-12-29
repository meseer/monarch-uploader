/**
 * Fistful API client: who this browser is connected to, and what the
 * script reports: that it is in use, and how a sync went.
 *
 * The user signs in on fistful.app. The script never sees or stores a
 * credential (ADR-010, ADR-012).
 */

import { API } from '../core/config';
import scriptInfo from '../scriptInfo.json';
import { createGMHttpClient, type HttpResponse } from '../core/httpClient';
import type { SyncOutcome } from '../services/syncReport';

const CONNECTION_URL = `${API.FISTFUL_URL}/uploader/v1/connection`;
const REPORTS_URL = `${API.FISTFUL_URL}/telemetry/v1/reports`;
const TIMEOUT_MS = 15 * 1000;

export interface FistfulConnection {
  /** Name of the person who signed in, as Google gave it to Fistful */
  personName: string;
  /** Address of their Google picture, if they have one */
  pictureUrl?: string;
  /** Name of this browser on fistful.app */
  browserLabel: string;
  /** ISO timestamp after which the user has to connect again */
  expiresAt: string;
  /** Stands for the person, if Fistful keeps a setup for them. It stays the same when they sign in again. */
  setupOwner?: string;
  /** Whether they can have their transactions on Fistful as well */
  maySendTransactions?: true;
  /** Where those can go. One this script still knows that is missing here was deleted on fistful.app. */
  households?: string[];
}

interface ConnectionResponse {
  person: { id?: string; name: string; picture?: string };
  browser: { id: string; label: string; expiresAt: string };
  setup?: boolean;
  uploads?: boolean;
  households?: unknown;
}

/** Fistful no longer answers this version of the script. Only an update helps. */
export class FistfulUpdateNeededError extends Error {
  constructor() {
    super('Fistful no longer supports this version of the uploader');
    this.name = 'FistfulUpdateNeededError';
  }
}

function request(method: 'GET' | 'DELETE'): Promise<HttpResponse> {
  return createGMHttpClient().request({ method, url: CONNECTION_URL, timeout: TIMEOUT_MS });
}

/**
 * Whether Fistful itself refused, and for this reason. The same status from
 * anything else (a proxy, a captive portal) says nothing about the connection.
 */
function isRefusal(response: HttpResponse, status: number, type: string): boolean {
  if (response.status !== status) return false;
  try {
    return (JSON.parse(response.responseText) as { type?: string } | null)?.type === type;
  } catch {
    return false;
  }
}

const isSignedOut = (response: HttpResponse): boolean => isRefusal(response, 401, 'signed_out');

function throwFailure(what: string, response: HttpResponse): never {
  if (isRefusal(response, 410, 'version_retired')) throw new FistfulUpdateNeededError();
  throw new Error(`Fistful ${what} failed with status ${response.status}`);
}

const isTextList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((one) => typeof one === 'string');

function isConnection(body: unknown): body is ConnectionResponse {
  const { person, browser } = (body ?? {}) as Partial<ConnectionResponse>;
  return (
    typeof person?.name === 'string' &&
    typeof browser?.id === 'string' &&
    typeof browser?.label === 'string' &&
    typeof browser?.expiresAt === 'string' &&
    !Number.isNaN(Date.parse(browser.expiresAt))
  );
}

/**
 * Ask Fistful who this browser is connected to
 * @returns The connection, or null when this browser is not connected
 */
export async function fetchFistfulConnection(): Promise<FistfulConnection | null> {
  const response = await request('GET');
  if (isSignedOut(response)) return null;
  if (response.status !== 200) throwFailure('connection check', response);

  let body: unknown;
  try {
    body = JSON.parse(response.responseText);
  } catch {
    throw new Error('Fistful connection check returned something other than JSON');
  }
  if (!isConnection(body)) {
    throw new Error('Fistful connection check returned an unexpected answer');
  }
  const { id, name, picture } = body.person;
  return {
    personName: name,
    ...(typeof picture === 'string' && picture.startsWith('https://') ? { pictureUrl: picture } : {}),
    browserLabel: body.browser.label,
    expiresAt: body.browser.expiresAt,
    ...(body.setup === true && typeof id === 'string' ? { setupOwner: id } : {}),
    ...(body.uploads === true ? { maySendTransactions: true } : {}),
    ...(isTextList(body.households) ? { households: body.households } : {}),
  };
}

/**
 * End this browser's connection on Fistful. Succeeds when there was none.
 */
export async function deleteFistfulConnection(): Promise<void> {
  const response = await request('DELETE');
  if (response.status === 204 || isSignedOut(response)) return;
  throwFailure('disconnect', response);
}

/** Sent without cookies, so a report never says who is signed in */
async function sendReport(what: string, report: { device?: string; events: object[] }): Promise<void> {
  const response = await createGMHttpClient().request({
    method: 'POST',
    url: REPORTS_URL,
    headers: { 'Content-Type': 'application/json' },
    data: JSON.stringify({ program: 'uploader', version: scriptInfo.version, ...report }),
    timeout: TIMEOUT_MS,
    anonymous: true,
  });
  if (response.status !== 204) throwFailure(what, response);
}

/**
 * Tell Fistful that this device was used, so that it can count devices and
 * the versions they run
 * @param device - A random number that stands for this device and nothing else
 * @param signedIn - Whether somebody is signed in here, never who
 */
export function reportFistfulUse(device: string, signedIn: boolean): Promise<void> {
  return sendReport('count', { device, events: [{ type: 'used', signedIn, daily: true }] });
}

/** Tell Fistful how a sync went. The device's number stays out, so the two can't be put together. */
export function sendSyncOutcome(outcome: SyncOutcome): Promise<void> {
  return sendReport('sync report', { events: [{ type: 'synced', id: crypto.randomUUID(), ...outcome }] });
}
