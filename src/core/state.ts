/**
 * State management for the Monarch uploader
 * This will eventually replace global variables in the original script
 */

import { debugLog } from './utils';

// ============================================================
// State shape interfaces
// ============================================================

interface AccountState {
  id: string | null;
  nickname: string;
}

interface MonarchAuth {
  csrfToken: string | null;
  sessionExpiresAt: string | null;
}

interface CanadaLifeAuth {
  token: string | null;
}

interface WealthsimpleAuth {
  authenticated: boolean;
  identityId: string | null;
  expiresAt: string | null;
}

interface AuthState {
  monarch: MonarchAuth;
  canadalife: CanadaLifeAuth;
  wealthsimple: WealthsimpleAuth;
}

interface AppState {
  currentAccount: AccountState;
  auth: AuthState;
}

type StateChangeCallback = (newState: AppState, prevState: AppState) => void;

// ============================================================
// StateManager class
// ============================================================

/**
 * Central state manager to maintain application state
 */
class StateManager {
  private state: AppState;
  private listeners: Record<string, StateChangeCallback[]>;

  constructor() {
    this.state = {
      // Current account context
      currentAccount: {
        id: null,
        nickname: 'unknown',
      },

      // Auth state
      auth: {
        monarch: {
          csrfToken: null,
          sessionExpiresAt: null,
        },
        canadalife: {
          token: null,
        },
        wealthsimple: {
          authenticated: false,
          identityId: null,
          expiresAt: null,
        },
      },
    };

    // Event listeners for state changes
    this.listeners = {};

    debugLog('StateManager initialized');
  }

  /**
   * Get current state
   */
  getState(): AppState {
    return { ...this.state };
  }

  /**
   * Update account information
   */
  setAccount(id: string | null, nickname: string): void {
    const prevState = { ...this.state };
    this.state.currentAccount = { id, nickname };

    // During transition, keep global variables in sync
    // This can be removed once refactoring is complete
    (window as unknown as Record<string, unknown>).currentAccountId = id;
    (window as unknown as Record<string, unknown>).currentAccountName = nickname;

    this.notifyListeners('account', prevState, this.state);
  }

  /**
   * Store one integration's auth state, notifying 'auth' listeners only when it
   * changed. Callers such as checkMonarchAuth() write the same values before
   * every API request, and the listeners rebuild UI on each notification.
   */
  private updateAuth<K extends keyof AuthState>(key: K, value: AuthState[K]): void {
    if (JSON.stringify(this.state.auth[key]) === JSON.stringify(value)) return;

    const prevState = { ...this.state, auth: { ...this.state.auth } };
    this.state.auth = { ...this.state.auth, [key]: value };

    this.notifyListeners('auth', prevState, this.state);
  }

  /**
   * Update Monarch authentication credentials (CSRF token + session expiry)
   */
  setMonarchAuth(credentials: { csrfToken: string | null; sessionExpiresAt: string | null } | null): void {
    this.updateAuth('monarch', credentials || { csrfToken: null, sessionExpiresAt: null });
  }

  /**
   * Update CanadaLife authentication token
   */
  setCanadaLifeAuth(token: string | null): void {
    this.updateAuth('canadalife', { token });
  }

  /**
   * Update Wealthsimple authentication status
   */
  setWealthsimpleAuth(authInfo: WealthsimpleAuth | null): void {
    this.updateAuth('wealthsimple', authInfo || {
      authenticated: false,
      identityId: null,
      expiresAt: null,
    });
  }

  /**
   * Add listener for state changes
   * @returns Function to remove the listener
   */
  addListener(type: string, callback: StateChangeCallback): () => void {
    if (!this.listeners[type]) {
      this.listeners[type] = [];
    }

    this.listeners[type].push(callback);

    // Return function to remove this listener
    return () => {
      this.listeners[type] = this.listeners[type].filter((cb) => cb !== callback);
    };
  }

  /**
   * Notify all registered listeners about state changes
   */
  notifyListeners(type: string, prevState?: AppState, newState?: AppState): void {
    const prev = prevState ?? this.state;
    const next = newState ?? this.state;

    // Call specific listeners
    if (this.listeners[type]) {
      this.listeners[type].forEach((callback) => callback(next, prev));
    }

    // Call wildcard listeners
    if (this.listeners['*']) {
      this.listeners['*'].forEach((callback) => callback(next, prev));
    }
  }
}

// Create singleton instance
const stateManager = new StateManager();

// Export the singleton instance as default
export default stateManager;

// Also export the StateManager class for testing
export { StateManager };

// Export state interfaces for external use
;