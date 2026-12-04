import { createAuth } from '../../../src/integrations/ia/source/auth';

describe('iA auth', () => {
  it('relies on browser-managed cookies and reports as connected', () => {
    const auth = createAuth();
    expect(auth.checkStatus()).toEqual({ authenticated: true });
    expect(auth.getCredentials()).toEqual({ autoManaged: true });
    expect(auth.pollingInterval).toBeNull();
  });

  it('never stores anything (ADR-010)', () => {
    GM_setValue.mockClear();
    window.localStorage.clear();
    window.sessionStorage.clear();
    const auth = createAuth();
    auth.setupMonitoring();
    auth.checkStatus();
    auth.getCredentials();
    auth.clearCredentials();
    expect(GM_setValue).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
});
