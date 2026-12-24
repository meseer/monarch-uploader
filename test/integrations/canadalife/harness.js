/** Shared helpers for the Canada Life API tests. */

import { TOKEN_KEY } from '../../../src/integrations/canadalife/source/auth';

/** Replace `fetch` with a mock. */
export function mockFetch() {
  global.fetch = vi.fn();
}

/** Put a session token where the page keeps it. */
export function signIn(token = 'valid-aura-token') {
  localStorage.setItem(TOKEN_KEY, token);
}

export function signOut() {
  localStorage.removeItem(TOKEN_KEY);
}

/** Decode the form fields of the Nth request. */
export function readAuraRequest(callIndex = 0) {
  const params = new URLSearchParams(global.fetch.mock.calls[callIndex][1].body);
  return {
    message: JSON.parse(params.get('message')),
    context: JSON.parse(params.get('aura.context')),
    token: params.get('aura.token'),
    pageURI: params.get('aura.pageURI'),
  };
}

/** The Apex class, method and parameters of the Nth request. */
export function readActionParams(callIndex = 0) {
  return readAuraRequest(callIndex).message.actions[0].params;
}
