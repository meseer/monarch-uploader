import { createAuth, readToken, waitForToken } from '../../../src/integrations/canadalife/source/auth';
import { signIn, signOut } from './harness';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn() }));

describe('Canada Life auth', () => {
  beforeEach(() => signOut());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads the token the page has now', () => {
    expect(readToken()).toBeNull();
    signIn('first');
    expect(readToken()).toBe('first');
    signIn(' second ');
    expect(readToken()).toBe('second');
  });

  it('treats unreadable page storage as signed out', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(readToken()).toBeNull();
  });

  it('waits for a token that appears shortly after login', async () => {
    vi.useFakeTimers();
    const token = waitForToken();
    setTimeout(() => signIn('late'), 600);
    await vi.runAllTimersAsync();
    expect(await token).toBe('late');
  });

  it('gives up waiting after a few seconds', async () => {
    vi.useFakeTimers();
    const token = waitForToken();
    await vi.runAllTimersAsync();
    expect(await token).toBeNull();
  });

  it('reports the status and never hands out or stores the token', () => {
    const auth = createAuth();
    expect(auth.checkStatus()).toEqual({ authenticated: false });
    expect(auth.getCredentials()).toBeNull();

    signIn('secret');
    auth.setupMonitoring();
    expect(auth.checkStatus()).toEqual({ authenticated: true });
    expect(auth.getCredentials()).toEqual({ autoManaged: true });
    auth.clearCredentials();
    expect(readToken()).toBe('secret');
    expect(GM_setValue).not.toHaveBeenCalled();
  });
});
