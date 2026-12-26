import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createAuth, readWebullCredentials } from '../../../src/integrations/webull/source/auth';

function clearCookies() {
  document.cookie.split(';').forEach((c) => {
    const name = c.split('=')[0].trim();
    if (name) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    }
  });
}

describe('webull auth', () => {
  beforeEach(() => {
    clearCookies();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    clearCookies();
    window.sessionStorage.clear();
  });

  it('returns null and unauthenticated when cookies are missing', () => {
    expect(readWebullCredentials()).toBeNull();
    const auth = createAuth();
    expect(auth.checkStatus()).toEqual({ authenticated: false });
    expect(auth.getCredentials()).toBeNull();
    expect(auth.pollingInterval).toBeNull();
    expect(() => auth.clearCredentials()).not.toThrow();
  });

  it('returns null when only one of web_lt or web_did is present', () => {
    document.cookie = 'web_lt=mock-access-token; path=/';
    expect(readWebullCredentials()).toBeNull();

    clearCookies();
    document.cookie = 'web_did=mock-device-id; path=/';
    expect(readWebullCredentials()).toBeNull();
  });

  it('reads web_lt, web_did cookies and base64-encoded JSON trade.tk from sessionStorage', () => {
    document.cookie = 'other=ignored; path=/';
    document.cookie = 'web_lt=mock-access-token; path=/';
    document.cookie = 'web_did=mock-device-id; path=/';
    window.sessionStorage.setItem('trade.tk', window.btoa(JSON.stringify('mock-trade-token')));

    const creds = readWebullCredentials();
    expect(creds).toEqual({
      accessToken: 'mock-access-token',
      deviceId: 'mock-device-id',
      tradeToken: 'mock-trade-token',
    });

    const auth = createAuth();
    expect(auth.checkStatus()).toEqual({ authenticated: true });
    expect(auth.getCredentials()).toEqual(creds);
  });

  it('returns tradeToken: null when trade.tk is absent or malformed', () => {
    document.cookie = 'web_lt=mock-access-token; path=/';
    document.cookie = 'web_did=mock-device-id; path=/';
    expect(readWebullCredentials()).toEqual({
      accessToken: 'mock-access-token',
      deviceId: 'mock-device-id',
      tradeToken: null,
    });

    window.sessionStorage.setItem('trade.tk', '!!!not-valid-base64!!!');
    expect(readWebullCredentials()?.tradeToken).toBeNull();

    window.sessionStorage.setItem('trade.tk', window.btoa(JSON.stringify('   ')));
    expect(readWebullCredentials()?.tradeToken).toBeNull();
  });

  it('handles cookies with empty values and sessionStorage errors gracefully', () => {
    document.cookie = 'web_lt=; path=/';
    document.cookie = 'web_did=mock-device-id; path=/';
    expect(readWebullCredentials()).toBeNull();

    document.cookie = 'web_lt=mock-access-token; path=/';
    const origGetItem = Storage.prototype.getItem;
    Storage.prototype.getItem = () => {
      throw new Error('blocked');
    };
    try {
      expect(readWebullCredentials()?.tradeToken).toBeNull();
    } finally {
      Storage.prototype.getItem = origGetItem;
    }
  });
});
