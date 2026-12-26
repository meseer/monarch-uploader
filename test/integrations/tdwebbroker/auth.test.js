import { createAuth } from '../../../src/integrations/tdwebbroker/source/auth';

describe('tdwebbroker auth', () => {
  it('relies on browser cookies and stores nothing', () => {
    const auth = createAuth();
    expect(auth.checkStatus()).toEqual({ authenticated: true });
    expect(auth.getCredentials()).toEqual({ autoManaged: true });
    expect(auth.pollingInterval).toBeNull();
    expect(() => {
      auth.setupMonitoring();
      auth.clearCredentials();
    }).not.toThrow();
  });
});
