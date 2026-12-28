/**
 * Fistful API client: transactions, locked in this browser before they get here.
 * A cookie of its own says that this browser may send them; the script never sees it.
 */

import { API } from '../core/config';
import { createGMHttpClient, type HttpResponse } from '../core/httpClient';
import { callFistful, FistfulRefusedError } from './fistfulSetup';

const BASE_URL = `${API.FISTFUL_URL}/upload/v1`;
const TIMEOUT_MS = 60 * 1000;
const MOST_TRIES = 4;

const request = (method: 'PUT' | 'DELETE', path: string, data?: string): Promise<HttpResponse> =>
  createGMHttpClient().request({
    method,
    url: `${BASE_URL}/${path}`,
    timeout: TIMEOUT_MS,
    ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, data }),
  });

function readType(response: HttpResponse): string {
  try {
    const { type } = JSON.parse(response.responseText) as { type?: unknown };
    return typeof type === 'string' ? type : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Let this browser send transactions to the household. Safe to repeat. */
export async function allowUploads(household: string): Promise<void> {
  await callFistful('PUT', 'uploads', { household });
}

/** This browser may send no more transactions. What it sent stays. */
export async function endUploads(): Promise<void> {
  const response = await request('DELETE', 'connection');
  if (response.status !== 204 && response.status !== 401) {
    throw new FistfulRefusedError(readType(response), response.status);
  }
}

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Send a step of a sync. The same step sent again counts once, so it is
 * repeated when the answer got lost.
 * @throws {FistfulRefusedError} When Fistful refuses it
 */
export async function sendSyncStep(household: string, path: string, step: object): Promise<Record<string, unknown>> {
  const data = JSON.stringify(step);
  let hasAsked = false;
  for (let tries = 1; ; tries += 1) {
    const response = await request('PUT', `syncs/${path}`, data).catch((error: Error) => error);
    if (!(response instanceof Error)) {
      if (response.status === 200) return JSON.parse(response.responseText) as Record<string, unknown>;
      const type = readType(response);
      if (response.status === 401 && type === 'signed_out' && !hasAsked) {
        // The first time in this browser, or the permission ran out
        hasAsked = true;
        await allowUploads(household);
        continue;
      }
      if (response.status !== 429 && response.status < 500) throw new FistfulRefusedError(type, response.status);
      if (tries >= MOST_TRIES) throw new FistfulRefusedError(type, response.status);
    } else if (tries >= MOST_TRIES) throw response;
    await wait(1000 * 2 ** tries);
  }
}
