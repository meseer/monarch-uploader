import {
  createAuth,
  readAuthorization,
  waitForAuthorization,
  SCOPES,
} from '../../../src/integrations/questrade/source/auth';
import { addSession } from './helpers';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn() }));

describe('Questrade auth', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the longest-lived valid token that has the scope', () => {
    addSession('short', { expiresIn: 60 });
    addSession('long', { expiresIn: 3600 });
    addSession('other-scope', { scope: 'brokerage.orders.all', expiresIn: 9000 });
    expect(readAuthorization(SCOPES.ACCOUNTS)).toBe('Bearer token-long');
    expect(readAuthorization(SCOPES.ORDERS)).toBe('Bearer token-other-scope');
    expect(readAuthorization(SCOPES.POSITIONS)).toBeNull();
  });

  it('ignores expired, unreadable, incomplete and unrelated entries', () => {
    addSession('expired', { expiresIn: -1 });
    addSession('empty', { token: '' });
    sessionStorage.setItem('oidc.user:https://login.questrade.com/:broken', '{');
    sessionStorage.setItem('oidc.user:https://login.questrade.com/:bare', '{}');
    sessionStorage.setItem('unrelated', 'x');
    expect(readAuthorization(SCOPES.ACCOUNTS)).toBeNull();
  });

  it('keeps an existing Bearer prefix', () => {
    addSession('prefixed', { token: 'Bearer abc' });
    expect(readAuthorization(SCOPES.ACCOUNTS)).toBe('Bearer abc');
  });

  it('waits for a token written after login', async () => {
    vi.useFakeTimers();
    const pending = waitForAuthorization(SCOPES.ACCOUNTS);
    await vi.advanceTimersByTimeAsync(300);
    addSession('late');
    await vi.advanceTimersByTimeAsync(600);
    await expect(pending).resolves.toBe('Bearer token-late');
  });

  it('gives up after the last retry', async () => {
    vi.useFakeTimers();
    const pending = waitForAuthorization(SCOPES.ACCOUNTS);
    await vi.advanceTimersByTimeAsync(7000);
    await expect(pending).resolves.toBeNull();
  });

  it('reports status without exposing or storing the token', () => {
    const auth = createAuth();
    auth.setupMonitoring();
    expect(auth.checkStatus()).toEqual({ authenticated: false });
    expect(auth.getCredentials()).toBeNull();
    addSession('ok');
    expect(auth.checkStatus()).toEqual({ authenticated: true });
    expect(auth.getCredentials()).toEqual({ autoManaged: true });
    auth.clearCredentials();
    expect(GM_setValue).not.toHaveBeenCalled();
  });
});
