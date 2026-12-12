/**
 * State management for the Questrade to Monarch balance uploader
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

interface UIIndicators {
  questrade: HTMLElement | null;
  questradeExpiry: HTMLElement | null;
  monarch: HTMLElement | null;
  lastDownloadedNote: HTMLElement | null;
}

interface UIState {
  buttonContainer: HTMLElement | null;
  indicators: UIIndicators;
}

interface QuestradeAuth {
  token: string | null;
  expiresAt: number;
}

interface MonarchAuth {
  csrfToken: string | null;
  sessionExpiresAt: string | null;
}

interface CanadaLifeAuth {
  token: string | null;
}

interface RogersBankAuth {
  credentials: Record<string, unknown> | null;
}

interface WealthsimpleAuth {
  authenticated: boolean;
  identityId: string | null;
  expiresAt: string | null;
}

interface AuthState {
  questrade: QuestradeAuth;
  monarch: MonarchAuth;
  canadalife: CanadaLifeAuth;
  rogersbank: RogersBankAuth;
  wealthsimple: WealthsimpleAuth;
}

interface AppState {
  currentAccount: AccountState;
  ui: UIState;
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

      // UI elements
      ui: {
        buttonContainer: null,
        indicators: {
          questrade: null,
          questradeExpiry: null,
          monarch: null,
          lastDownloadedNote: null,
        },
      },

      // Auth state
      auth: {
        questrade: {
          token: null,
          expiresAt: 0,
        },
        monarch: {
          csrfToken: null,
          sessionExpiresAt: null,
        },
        canadalife: {
          token: null,
        },
        rogersbank: {
          credentials: null,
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
   * Update UI elements references
   */
  setUiElement(elementName: string, element: HTMLElement): void {
    const prevState = { ...this.state };

    if (elementName === 'buttonContainer') {
      this.state.ui.buttonContainer = element;
    } else if (Object.keys(this.state.ui.indicators).includes(elementName)) {
      (this.state.ui.indicators as unknown as Record<string, HTMLElement | null>)[elementName] = element;
    } else {
      debugLog(`Warning: Unknown UI element "${elementName}"`);
    }

    this.notifyListeners('ui', prevState, this.state);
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
   * Update Questrade authentication token
   */
  setQuestradeAuth(tokenInfo: { token: string; expires_at: number } | null): void {
    this.updateAuth('questrade', {
      token: tokenInfo ? tokenInfo.token : null,
      expiresAt: tokenInfo ? tokenInfo.expires_at * 1000 : 0,
    });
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
   * Update Rogers Bank authentication credentials
   */
  setRogersBankAuth(credentials: Record<string, unknown> | null): void {
    this.updateAuth('rogersbank', { credentials });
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