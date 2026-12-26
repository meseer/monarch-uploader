/**
 * Low-level Aura (Salesforce Experience Cloud) transport for Canada Life.
 *
 * Canada Life's member portal exposes its data through Aura's
 * `ApexActionController`. Requests are form-encoded POSTs carrying four fields:
 * `message` (the action payload), `aura.context`, `aura.pageURI` and
 * `aura.token`.
 *
 * @module integrations/canadalife/source/auraClient
 */

import { debugLog } from '../../../core/utils';
import { CanadaLifeApiError, CanadaLifeTokenExpiredError } from './errors';
import { waitForToken } from './auth';
import { getAuraContext, harvestAuraContext } from './auraContext';
import { checkApiResponseForErrors } from './responseErrors';
import type { AuraApiCallOptions } from './types';

/** Aura endpoint for Apex action execution */
const AURA_ENDPOINT = 'https://my.canadalife.com/s/sfsites/aura?r=13&aura.ApexAction.execute=1';

/** Page URI sent with every request (must be a real community page) */
const AURA_PAGE_URI = '/s/activity-reports';

/**
 * Build an `aura://ApexActionController/ACTION$execute` payload.
 *
 * Canada Life's current controllers are non-namespaced (`namespace: ''`); the
 * retired Vlocity ones required `namespace: 'vlocity_ins'`.
 *
 * @param options - Action descriptor
 * @param options.id - Aura action id (any unique `N;a` string)
 * @param options.classname - Apex controller class name
 * @param options.method - Apex method name
 * @param options.params - Method parameters (omitted entirely when undefined)
 * @param options.namespace - Apex namespace (defaults to '' for Mclaw controllers)
 * @returns Payload object for the `message` form field
 */
export function buildApexActionPayload(options: {
  id: string;
  classname: string;
  method: string;
  params?: Record<string, unknown>;
  namespace?: string;
}): Record<string, unknown> {
  const { id, classname, method, params, namespace = '' } = options;

  const actionParams: Record<string, unknown> = {
    namespace,
    classname,
    method,
    cacheable: false,
    isContinuation: false,
  };

  // Some methods (e.g. IMSCommunityHelperSfiLwc.getSponsorInfo) take no
  // arguments and must not receive a `params` key at all.
  if (params !== undefined) {
    actionParams.params = params;
  }

  return {
    actions: [
      {
        id,
        descriptor: 'aura://ApexActionController/ACTION$execute',
        callingDescriptor: 'UNKNOWN',
        params: actionParams,
      },
    ],
  };
}

/** Strip the comment wrapper Salesforce sometimes puts around Aura responses. */
function stripResponseWrapper(rawResponse: string): string {
  const secure = /^\/\*-secure-[^\n]*\n([\s\S]*)\*\/\s*$/.exec(rawResponse);
  if (secure) return secure[1];
  const plain = /^\/\*([\s\S]*)\*\/$/.exec(rawResponse);
  return plain ? plain[1] : rawResponse;
}

/** Parse an Aura response body, with or without the comment wrapper. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseAuraResponse(rawResponse: string): any {
  try {
    return JSON.parse(stripResponseWrapper(rawResponse));
  } catch (error) {
    throw new CanadaLifeApiError(`Canada Life sent a response that is not JSON: ${(error as Error).message}`, null);
  }
}

/**
 * Unwrap `actions[0].returnValue.returnValue`: an object from the current
 * controllers, a JSON string from the retired ones.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractNestedReturnValue(responseData: any): any {
  const nested = responseData?.actions?.[0]?.returnValue?.returnValue;
  if (!nested) {
    throw new CanadaLifeApiError('No return value in Canada Life API response', responseData);
  }
  return typeof nested === 'string' ? JSON.parse(nested) : nested;
}

/** Send one Aura action. The browser adds the session cookies itself. */
async function postAuraRequest(
  payload: Record<string, unknown>,
  auraToken: string,
  signal?: AbortSignal,
): Promise<string> {
  const response = await fetch(AURA_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body: new URLSearchParams({
      message: JSON.stringify(payload),
      'aura.context': getAuraContext(),
      'aura.pageURI': AURA_PAGE_URI,
      'aura.token': auraToken,
    }).toString(),
    signal,
  });

  if (!response.ok) {
    throw new CanadaLifeApiError(`Canada Life request failed: ${response.status} ${response.statusText}`.trim(), null);
  }
  return response.text();
}

/**
 * Call a Canada Life Apex action and return its payload.
 *
 * When the session token was rejected but the page has a newer one by now, the
 * call is retried once with it.
 *
 * @param payload - Action from `buildApexActionPayload`
 * @param options - Call options
 * @returns The payload the action returned
 * @throws `CanadaLifeTokenExpiredError` or `CanadaLifeApiError`
 */
export async function makeAuraApiCall(
  payload: Record<string, unknown>,
  options: AuraApiCallOptions = {},
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  const auraToken = await waitForToken();
  if (!auraToken) {
    throw new CanadaLifeTokenExpiredError('Not signed in to Canada Life. Please sign in and try again.');
  }

  try {
    const responseData = parseAuraResponse(await postAuraRequest(payload, auraToken, options.signal));
    // Cache the server's own fwuid so subsequent calls stay in sync
    harvestAuraContext(responseData);
    checkApiResponseForErrors(responseData, auraToken);
    return checkApiResponseForErrors(extractNestedReturnValue(responseData), auraToken);
  } catch (error) {
    if (error instanceof CanadaLifeTokenExpiredError && error.recoverable && !options.isRetry) {
      debugLog('[Canada Life] The page refreshed its token, retrying the request');
      return makeAuraApiCall(payload, { ...options, isRetry: true });
    }
    throw error;
  }
}
