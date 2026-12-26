/**
 * Fistful API client: the user's setup, and the key that comes with it.
 * The browser's own Fistful cookie says whose it is; the script never sees it.
 */

import { API } from '../core/config';
import { createGMHttpClient, type HttpResponse } from '../core/httpClient';

const BASE_URL = `${API.FISTFUL_URL}/uploader/v1`;
const TIMEOUT_MS = 20 * 1000;

/** With neither open nor locked, it was removed */
export interface StoredPart {
  id: string;
  version: number;
  /** Which shape is inside */
  format: number;
  /** JSON that Fistful can read */
  open?: string;
  locked?: string;
}

export interface StoredSetup {
  /** Goes up by one with every save */
  revision: number;
  /** Goes up when the user starts again with a new key */
  generation: number;
  parts: StoredPart[];
}

export interface PartChange {
  id: string;
  /** The version it was made from. 0: there was none. */
  replaces: number;
  format: number;
  open?: string;
  locked?: string;
  keepOld?: boolean;
}

export interface SaveResult {
  revision: number;
  saved: string[];
  /** Parts that somebody else changed first, as they are now. These were not saved. */
  changed: StoredPart[];
}

/** Fistful answered, and refused. `type` says why. */
export class FistfulRefusedError extends Error {
  constructor(
    public readonly type: string,
    status: number,
  ) {
    super(`Fistful refused with ${type} (${status})`);
    this.name = 'FistfulRefusedError';
  }
}

function readBody(response: HttpResponse): Record<string, unknown> {
  try {
    const body = JSON.parse(response.responseText) as unknown;
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** @returns The body of the answer, or nothing if it has none */
export async function callFistful(
  method: 'GET' | 'PUT' | 'DELETE',
  path: string,
  data?: object,
): Promise<Record<string, unknown>> {
  const response = await createGMHttpClient().request({
    method,
    url: `${BASE_URL}/${path}`,
    timeout: TIMEOUT_MS,
    ...(data ? { headers: { 'Content-Type': 'application/json' }, data: JSON.stringify(data) } : {}),
  });
  const body = readBody(response);
  if (response.status >= 200 && response.status < 300) return body;
  throw new FistfulRefusedError(typeof body.type === 'string' ? body.type : 'unknown', response.status);
}

export function expectAnswer(isAsExpected: boolean): void {
  if (!isAsExpected) throw new Error('Fistful returned an unexpected answer');
}

/** @param since - Only what changed after this revision */
export async function readStoredSetup(since: number): Promise<StoredSetup> {
  const body = await callFistful('GET', `setup?since=${since}`);
  expectAnswer(typeof body.revision === 'number' && typeof body.generation === 'number' && Array.isArray(body.parts));
  return body as unknown as StoredSetup;
}

/** @param save - An id for this save. Sent again with the same one, it is saved once. */
export async function saveStoredSetup(save: string, generation: number, changes: PartChange[]): Promise<SaveResult> {
  const body = await callFistful('PUT', `setup/saves/${save}`, { generation, changes });
  expectAnswer(typeof body.revision === 'number' && Array.isArray(body.saved) && Array.isArray(body.changed));
  return body as unknown as SaveResult;
}

/** What fistful.app's window left for this page, or null if it is not there yet */
export async function takeHandover(id: string): Promise<string | null> {
  try {
    const body = await callFistful('GET', `handovers/${id}`);
    expectAnswer(typeof body.locked === 'string');
    return body.locked as string;
  } catch (error) {
    if (error instanceof FistfulRefusedError && error.type === 'not_found') return null;
    throw error;
  }
}
