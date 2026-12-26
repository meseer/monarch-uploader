/**
 * Tests for the Rogers Bank auth handler
 *
 * The handler fronts the in-memory credential capture: it installs the
 * network hooks, reports the status and relays changes to listeners.
 */

import { createAuth } from '../../../src/integrations/rogersbank/source/auth';
import { clearRogersBankCredentials } from '../../../src/integrations/rogersbank/source/credentialCapture';
import {
  ACCOUNT_DETAIL_URL,
  PROFILE_URL,
  PAGE_HEADERS,
  CAPTURED,
  installFakeXhr,
  sendPageXhr,
  useInMemoryGmStorage,
} from '../../helpers/rogersBankPage';

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

vi.mock('../../../src/ui/toast', () => ({
  default: { show: vi.fn() },
}));

describe('Rogers Bank auth', () => {
  let auth;

  beforeEach(() => {
    clearRogersBankCredentials();
    vi.clearAllMocks();
    useInMemoryGmStorage();
    installFakeXhr();
    globalThis.fetch = vi.fn();
    auth = createAuth();
  });

  test('is event-driven, with no polling', () => {
    expect(auth.pollingInterval).toBeNull();
  });

  test('is not authenticated before the page makes an API request', () => {
    auth.setupMonitoring();

    expect(auth.checkStatus()).toEqual({ authenticated: false });
    expect(auth.getCredentials()).toBeNull();
  });

  test('is not authenticated while only some credentials are captured', () => {
    auth.setupMonitoring();
    sendPageXhr(PROFILE_URL, { Authorization: PAGE_HEADERS.Authorization });

    expect(auth.checkStatus()).toEqual({ authenticated: false });
    expect(auth.getCredentials()).toBeNull();
  });

  test('captures credentials from the page once monitoring is set up', () => {
    auth.setupMonitoring();
    sendPageXhr(ACCOUNT_DETAIL_URL);

    expect(auth.checkStatus()).toEqual({ authenticated: true });
    expect(auth.getCredentials()).toEqual(expect.objectContaining(CAPTURED));
  });

  test('notifies status listeners until they unsubscribe', () => {
    const listener = vi.fn();
    auth.setupMonitoring();
    const unsubscribe = auth.onStatusChange(listener);

    sendPageXhr(ACCOUNT_DETAIL_URL);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    auth.clearCredentials();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  test('clears the captured credentials', () => {
    auth.setupMonitoring();
    sendPageXhr(ACCOUNT_DETAIL_URL);

    auth.clearCredentials();

    expect(auth.checkStatus()).toEqual({ authenticated: false });
  });

  test('shares the capture between handler instances', () => {
    auth.setupMonitoring();
    sendPageXhr(ACCOUNT_DETAIL_URL);

    expect(createAuth().checkStatus()).toEqual({ authenticated: true });
  });
});
