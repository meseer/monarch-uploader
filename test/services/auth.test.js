/**
 * Auth Service Tests
 *
 * Tests for Monarch session-based authentication (csrf token + session cookies).
 */

import authService, {
  AuthError,
  getMonarchCredentials,
  checkMonarchAuth,
  isSessionExpired,
  clearMonarchCredentials,
} from '../../src/services/auth';
import stateManager from '../../src/core/state';
import { STORAGE } from '../../src/core/config';

// Mock dependencies
vi.mock('../../src/core/state', () => {
  const mock = {
    setMonarchAuth: vi.fn(),
    getState: vi.fn().mockReturnValue({}),
  };
  return { ...mock, default: mock };
});

// Mock GM storage functions
global.GM_getValue = vi.fn();
global.GM_setValue = vi.fn();

// Mock sessionStorage will be set up in beforeEach using the global setup

describe('Auth Service', () => {
  beforeEach(() => {
    // Clear mocks except sessionStorage (which is fresh from setup.js)
    global.GM_getValue.mockClear();
    global.GM_setValue.mockClear();
    stateManager.setMonarchAuth.mockClear();

    // Set up console mocks for debugLog
    global.console = { log: vi.fn() };

    // Invalidate any token cache by mocking Date.now to be far in future
    // This ensures each test starts with a fresh cache lookup
    const mockNow = Date.now() + 10000; // 10 seconds in future
    vi.spyOn(Date, 'now').mockReturnValue(mockNow);
  });

  afterEach(() => {
    // Restore Date.now mock after each test
    vi.restoreAllMocks();
  });

  describe('Monarch Authentication (Session-based)', () => {
    describe('getMonarchCredentials', () => {
      test('should return null when no csrf token is stored', () => {
        global.GM_getValue.mockReturnValue(undefined);

        const result = getMonarchCredentials();
        expect(result).toBeNull();
      });

      test('should return credentials when csrf token exists', () => {
        global.GM_getValue.mockImplementation((key) => {
          if (key === STORAGE.MONARCH_CSRF_TOKEN) return 'test_csrf_token';
          if (key === STORAGE.MONARCH_SESSION_EXPIRES_AT) return '2099-12-31T23:59:59Z';
          return undefined;
        });

        const result = getMonarchCredentials();
        expect(result).toEqual({
          csrfToken: 'test_csrf_token',
          sessionExpiresAt: '2099-12-31T23:59:59Z',
        });
      });

      test('should return credentials with null sessionExpiresAt when only csrf token exists', () => {
        global.GM_getValue.mockImplementation((key) => {
          if (key === STORAGE.MONARCH_CSRF_TOKEN) return 'test_csrf_token';
          return undefined;
        });

        const result = getMonarchCredentials();
        expect(result).toEqual({
          csrfToken: 'test_csrf_token',
          sessionExpiresAt: null,
        });
      });
    });

    describe('isSessionExpired', () => {
      test('should return true when expiresAt is null', () => {
        expect(isSessionExpired(null)).toBe(true);
      });

      test('should return true when session is expired', () => {
        const pastDate = '2020-01-01T00:00:00Z';
        expect(isSessionExpired(pastDate)).toBe(true);
      });

      test('should return false when session is valid (far future)', () => {
        const futureDate = '2099-12-31T23:59:59Z';
        expect(isSessionExpired(futureDate)).toBe(false);
      });

      test('should return true when session expires within 60-second buffer', () => {
        // Set Date.now to a known time
        const mockNow = 1700000000000;
        vi.spyOn(Date, 'now').mockReturnValue(mockNow);

        // Session expires in 30 seconds (within 60-second buffer)
        const nearExpiry = new Date(mockNow + 30000).toISOString();
        expect(isSessionExpired(nearExpiry)).toBe(true);
      });

      test('should return false when session expires beyond 60-second buffer', () => {
        const mockNow = 1700000000000;
        vi.spyOn(Date, 'now').mockReturnValue(mockNow);

        // Session expires in 120 seconds (beyond 60-second buffer)
        const safeExpiry = new Date(mockNow + 120000).toISOString();
        expect(isSessionExpired(safeExpiry)).toBe(false);
      });

      test('should return true for invalid date strings', () => {
        expect(isSessionExpired('not-a-date')).toBe(true);
      });
    });

    describe('checkMonarchAuth', () => {
      test('should return authenticated when valid credentials exist with future expiry', () => {
        global.GM_getValue.mockImplementation((key) => {
          if (key === STORAGE.MONARCH_CSRF_TOKEN) return 'valid_csrf_token';
          if (key === STORAGE.MONARCH_SESSION_EXPIRES_AT) return '2099-12-31T23:59:59Z';
          return undefined;
        });

        const result = checkMonarchAuth();

        expect(result.authenticated).toBe(true);
        expect(result.message).toBe('Authenticated with Monarch Money');
        expect(result.credentials).toEqual({
          csrfToken: 'valid_csrf_token',
          sessionExpiresAt: '2099-12-31T23:59:59Z',
        });
        expect(stateManager.setMonarchAuth).toHaveBeenCalledWith({
          csrfToken: 'valid_csrf_token',
          sessionExpiresAt: '2099-12-31T23:59:59Z',
        });
      });

      test('should return not authenticated when no credentials exist', () => {
        global.GM_getValue.mockReturnValue(undefined);

        const result = checkMonarchAuth();

        expect(result.authenticated).toBe(false);
        expect(result.message).toContain('Not authenticated');
        expect(result.credentials).toBeUndefined();
        expect(stateManager.setMonarchAuth).toHaveBeenCalledWith(null);
      });

      test('should return not authenticated when session is expired', () => {
        global.GM_getValue.mockImplementation((key) => {
          if (key === STORAGE.MONARCH_CSRF_TOKEN) return 'expired_csrf_token';
          if (key === STORAGE.MONARCH_SESSION_EXPIRES_AT) return '2020-01-01T00:00:00Z';
          return undefined;
        });

        const result = checkMonarchAuth();

        expect(result.authenticated).toBe(false);
        expect(result.message).toContain('expired');
      });
    });

    describe('clearMonarchCredentials', () => {
      test('should clear stored credentials and update state', () => {
        clearMonarchCredentials();

        expect(global.GM_setValue).toHaveBeenCalledWith(STORAGE.MONARCH_CSRF_TOKEN, '');
        expect(global.GM_setValue).toHaveBeenCalledWith(STORAGE.MONARCH_SESSION_EXPIRES_AT, '');
        expect(stateManager.setMonarchAuth).toHaveBeenCalledWith(null);
      });
    });

    describe('saveMonarchCredentials', () => {
      test('should store csrf token and session expiry', () => {
        authService.saveMonarchCredentials('new_csrf_token', '2099-12-31T23:59:59Z');

        expect(global.GM_setValue).toHaveBeenCalledWith(STORAGE.MONARCH_CSRF_TOKEN, 'new_csrf_token');
        expect(global.GM_setValue).toHaveBeenCalledWith(STORAGE.MONARCH_SESSION_EXPIRES_AT, '2099-12-31T23:59:59Z');
        expect(stateManager.setMonarchAuth).toHaveBeenCalledWith({
          csrfToken: 'new_csrf_token',
          sessionExpiresAt: '2099-12-31T23:59:59Z',
        });
      });

      test('should store only csrf token when no expiry provided', () => {
        authService.saveMonarchCredentials('csrf_only');

        expect(global.GM_setValue).toHaveBeenCalledWith(STORAGE.MONARCH_CSRF_TOKEN, 'csrf_only');
        expect(stateManager.setMonarchAuth).toHaveBeenCalledWith({
          csrfToken: 'csrf_only',
          sessionExpiresAt: null,
        });
      });

      test('should throw AuthError on storage failure', () => {
        global.GM_setValue.mockImplementationOnce(() => {
          throw new Error('Storage error');
        });

        expect(() => {
          authService.saveMonarchCredentials('test_token');
        }).toThrow(AuthError);
      });

      test('should not save when csrf token is empty', () => {
        authService.saveMonarchCredentials('');

        expect(global.GM_setValue).not.toHaveBeenCalled();
      });
    });
  });
});
