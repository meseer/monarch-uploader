/**
 * GraphQL transport for the Wealthsimple API
 */

import { debugLog } from '../../../core/utils';
import { createGMHttpClient, type HttpResponse } from '../../../core/httpClient';
import { readCookieAuth, rejectToken } from './auth';

const GRAPHQL_URL = 'https://my.wealthsimple.com/graphql';

/** Operations that answer 403 when they are sent an identity ID */
const OPERATIONS_WITHOUT_IDENTITY = new Set([
  'FetchFundingIntent',
  'FetchFundingIntentStatusSummary',
  'FetchInternalTransfer',
  'FetchFundsTransfer',
  'FetchSoOrdersExtendedOrder',
  'FetchActivityByOrdersServiceOrderId',
  'FetchCryptoOrder',
  'FetchAccountCurrentFinancialPositions',
]);

/** The `data` of a GraphQL response, or an error that says what went wrong */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readResponse({ status, responseText }: HttpResponse, operationName: string): any {
  if (status === 401) throw new Error('Auth token expired. Please refresh the page.');
  if (status === 404) throw new Error(`Resource not found: ${operationName}`);
  if (status >= 500) throw new Error('Server error. Please try again later.');
  if (status < 200 || status >= 300) throw new Error(`API Error: Received status ${status}`);

  let body: { data?: unknown; errors?: Array<{ message?: string } | null> };
  try {
    body = responseText ? JSON.parse(responseText) : {};
  } catch (error) {
    throw new Error(`Failed to parse response: ${(error as Error).message}`, { cause: error });
  }
  if (body.errors && body.errors.length > 0) {
    debugLog('GraphQL errors:', body.errors);
    throw new Error(`GraphQL Error: ${body.errors.map((entry) => entry?.message).join(', ')}`);
  }
  return body.data;
}

/**
 * Make a GraphQL query to Wealthsimple API
 * @param operationName - GraphQL operation name
 * @param query - GraphQL query string
 * @param variables - Query variables
 * @returns API response data
 */
export async function makeGraphQLQuery(
  operationName: string,
  query: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  variables: Record<string, any> = {},
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  const { cookieValue, status: auth } = readCookieAuth();
  if (!auth.authenticated) {
    throw new Error('Wealthsimple auth token not found. Please refresh the page.');
  }

  if (!variables.identityId && auth.identityId && !OPERATIONS_WITHOUT_IDENTITY.has(operationName)) {
    variables.identityId = auth.identityId;
  }
  debugLog(`Making GraphQL query: ${operationName}`, { variables });

  let response: HttpResponse;
  try {
    response = await createGMHttpClient().request({
      method: 'POST',
      url: GRAPHQL_URL,
      headers: {
        authorization: `Bearer ${auth.token}`,
        'content-type': 'application/json',
        origin: 'https://my.wealthsimple.com',
        referer: 'https://my.wealthsimple.com/app/home',
      },
      data: JSON.stringify({ operationName, query, variables }),
    });
  } catch (error) {
    debugLog('Wealthsimple API network error:', error);
    throw new Error('Network error. Please check your connection.', { cause: error });
  }

  if (response.status === 401) {
    debugLog('Wealthsimple rejected the access token (401); waiting for the page to refresh its cookie');
    rejectToken(cookieValue);
  }
  return readResponse(response, operationName);
}
