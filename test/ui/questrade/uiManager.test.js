/**
 * Questrade UI Manager Tests
 * Focused on injection point behavior: appending the container to .sidebar__content.
 */

import { initSingleAccountUI, initAllAccountsUI } from '../../../src/ui/questrade/uiManager';
import * as uploadButtonModule from '../../../src/ui/questrade/components/uploadButton';
import * as toastModule from '../../../src/ui/toast';
import * as utilsModule from '../../../src/core/utils';
import stateManager from '../../../src/core/state';
import { createMonarchLoginLink } from '../../../src/ui/components/monarchLoginLink';

// ── Dependency mocks ──────────────────────────────────────────────────────────

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
  isQuestradeAllAccountsPage: vi.fn(() => false),
  getLastUpdateDate: vi.fn(() => null),
}));

vi.mock('../../../src/core/config', () => ({
  STORAGE: {
    MONARCH_CSRF_TOKEN: 'monarch_csrf_token', MONARCH_SESSION_EXPIRES_AT: 'monarch_session_expires_at',
    DEVELOPMENT_MODE: 'development_mode',
  },
}));

vi.mock('../../../src/core/state', () => {
  const state = {
    getState: vi.fn(() => ({
      currentAccount: { id: null, nickname: 'unknown' },
      ui: { indicators: {} },
    })),
    setUiElement: vi.fn(),
    addListener: vi.fn(() => vi.fn()), // returns unsubscribe fn
  };
  return { ...state, default: state };
});

vi.mock('../../../src/api/questrade', () => ({
  default: {
    getToken: vi.fn(() => null),
  },
}));

vi.mock('../../../src/ui/toast', () => ({
  default: { show: vi.fn() },
}));

vi.mock('../../../src/ui/components/settingsModal', () => ({
  showSettingsModal: vi.fn(),
}));

vi.mock('../../../src/ui/components/monarchLoginLink', () => ({
  createMonarchLoginLink: vi.fn(() => null),
}));

vi.mock('../../../src/ui/questrade/components/uploadButton', () => ({
  default: {
    createSingleAccountUploadButton: vi.fn(),
    createBulkUploadButton: vi.fn(),
    setSyncButtonIdleLabel: vi.fn(),
  },
  createTestingSection: vi.fn(() => null),
}));

vi.mock('../../../src/services/questrade/balance', () => ({
  getAccountsForSync: vi.fn(async () => [
    { questradeAccount: { id: 'acc1', nickname: 'TFSA', type: 'TFSA' } },
  ]),
}));

// ── GM globals ────────────────────────────────────────────────────────────────

globalThis.GM_getValue = vi.fn(() => null);
globalThis.GM_setValue = vi.fn();

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Sets window.location.pathname for the current test using history.pushState,
 * which is fully supported in jsdom and avoids navigation interception.
 */
function setPathname(pathname) {
  history.pushState({}, '', pathname);
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Questrade UI Manager — injection point', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '';
    setPathname('/accounts/12345');

    // Return real DOM elements from upload button mocks (can't use document in jest.mock factory)
    const uploadButtonMock = uploadButtonModule.default;
    uploadButtonMock.createSingleAccountUploadButton.mockReturnValue(document.createElement('button'));
    uploadButtonMock.createBulkUploadButton.mockReturnValue(document.createElement('button'));
  });

  // ── initSingleAccountUI ────────────────────────────────────────────────────

  describe('initSingleAccountUI', () => {
    test('injects #balance-uploader-container before app-general-account-sidebar inside nested Shadow DOM', async () => {
      const shell = document.createElement('investing-shell-root');
      const shellShadow = shell.attachShadow({ mode: 'open' });
      const trading = document.createElement('trading-root');
      const tradingShadow = trading.attachShadow({ mode: 'open' });
      shellShadow.appendChild(trading);
      document.body.appendChild(shell);

      const rightCol = document.createElement('div');
      rightCol.className = 'col-12 col-lg-4 pl-lg-40 mt-lg-0';
      const generalSidebar = document.createElement('app-general-account-sidebar');
      rightCol.appendChild(generalSidebar);
      tradingShadow.appendChild(rightCol);

      await initSingleAccountUI();

      const container = tradingShadow.getElementById('balance-uploader-container');
      expect(container).not.toBeNull();
      expect(generalSidebar.previousElementSibling).toBe(container);
      expect(rightCol.contains(container)).toBe(true);

      // Second call reuses existing container without duplicating
      await initSingleAccountUI();
      expect(tradingShadow.querySelectorAll('#balance-uploader-container')).toHaveLength(1);

      // Re-attaches if Angular re-renders the column
      rightCol.remove();
      const newRightCol = document.createElement('div');
      newRightCol.className = 'col-12 col-lg-4 pl-lg-40 mt-lg-0';
      const newGeneralSidebar = document.createElement('app-general-account-sidebar');
      newRightCol.appendChild(newGeneralSidebar);
      tradingShadow.appendChild(newRightCol);
      await Promise.resolve();
      expect(newGeneralSidebar.previousElementSibling).toBe(container);
    });

    test('falls back to prepending to div.col-12.col-lg-4 when app-general-account-sidebar is absent', async () => {
      const rightCol = document.createElement('div');
      rightCol.className = 'col-12 col-lg-4 pl-lg-40 mt-lg-0';
      const existingChild = document.createElement('div');
      existingChild.id = 'pre-existing';
      rightCol.appendChild(existingChild);
      document.body.appendChild(rightCol);

      await initSingleAccountUI();

      const container = document.getElementById('balance-uploader-container');
      expect(rightCol.firstElementChild).toBe(container);
      expect(rightCol.lastElementChild).toBe(existingChild);

      // Second call reuses without moving/duplicating
      await initSingleAccountUI();
      expect(rightCol.querySelectorAll('#balance-uploader-container')).toHaveLength(1);
    });

    test('shows toast and returns early when account right sidebar is never found', async () => {
      const toast = toastModule.default;

      vi.useFakeTimers();

      const promise = initSingleAccountUI();
      await vi.advanceTimersByTimeAsync(30000);
      await promise;

      expect(toast.show).toHaveBeenCalledWith(
        'UI element not found - please refresh the page',
        'warning',
      );

      vi.useRealTimers();
    });

    test('does nothing when URL has no account ID', async () => {
      setPathname('/dashboard');

      const rightCol = document.createElement('div');
      rightCol.className = 'col-12 col-lg-4';
      document.body.appendChild(rightCol);

      await initSingleAccountUI();

      expect(document.getElementById('balance-uploader-container')).toBeNull();
    });
  });

  // ── account listener ───────────────────────────────────────────────────────

  describe('account listener', () => {
    // Inside a shadow root, like Questrade's page, so the sidebar observer
    // watches that root and not the document the next test builds on
    function setUpAccountSidebar() {
      createMonarchLoginLink.mockReturnValue(document.createElement('a'));
      const host = document.createElement('trading-root');
      const rightCol = document.createElement('div');
      rightCol.className = 'col-12 col-lg-4';
      rightCol.appendChild(document.createElement('app-general-account-sidebar'));
      host.attachShadow({ mode: 'open' }).appendChild(rightCol);
      document.body.appendChild(host);
    }

    function accountListener() {
      const call = stateManager.addListener.mock.calls.find(([event]) => event === 'account');
      return call[1];
    }

    test('relabels the upload button through the busy-aware helper once the account is known', async () => {
      setUpAccountSidebar();
      const button = document.createElement('button');
      uploadButtonModule.default.createSingleAccountUploadButton.mockReturnValue(button);

      await initSingleAccountUI();
      accountListener()({ currentAccount: { id: '12345', nickname: 'TFSA' } });

      expect(uploadButtonModule.default.setSyncButtonIdleLabel)
        .toHaveBeenCalledWith(button, 'Upload TFSA to Monarch');
    });

    test('leaves the label alone while the account is still unknown', async () => {
      setUpAccountSidebar();

      await initSingleAccountUI();
      accountListener()({ currentAccount: { id: '12345', nickname: 'unknown' } });

      expect(uploadButtonModule.default.setSyncButtonIdleLabel).not.toHaveBeenCalled();
    });
  });

  // ── initAllAccountsUI ──────────────────────────────────────────────────────

  describe('initAllAccountsUI', () => {
    beforeEach(() => {
      const { isQuestradeAllAccountsPage } = utilsModule;
      isQuestradeAllAccountsPage.mockReturnValue(true);
    });

    test('injects #balance-uploader-container before desktop home_sidebar inside nested Shadow DOM', async () => {
      const shell = document.createElement('investing-shell-root');
      const shellShadow = shell.attachShadow({ mode: 'open' });
      const trading = document.createElement('trading-root');
      const tradingShadow = trading.attachShadow({ mode: 'open' });
      shellShadow.appendChild(trading);
      document.body.appendChild(shell);

      // Mobile placement appears earlier in DOM (hidden on desktop)
      const mobileCol = document.createElement('div');
      const mobileCards = document.createElement('app-content-cards-container');
      mobileCards.setAttribute('placement', 'home_sidebar');
      mobileCards.className = 'd-block d-lg-none mb-24';
      mobileCol.appendChild(mobileCards);
      tradingShadow.appendChild(mobileCol);

      // Desktop right-sidebar placement
      const desktopCol = document.createElement('div');
      desktopCol.className = 'col-12 col-lg-4 pl-lg-40 mt-lg-0';
      const existingSibling = document.createElement('div');
      existingSibling.id = 'pre-existing';
      const desktopCards = document.createElement('app-content-cards-container');
      desktopCards.setAttribute('placement', 'home_sidebar');
      desktopCards.className = 'd-none d-lg-block mt-32 mb-16';
      desktopCards.style.display = 'none';
      const innerCards = document.createElement('div');
      innerCards.className = 'content-cards-container content-cards-container--empty';
      innerCards.setAttribute('data-placement', 'home_sidebar');
      desktopCards.appendChild(innerCards);
      desktopCol.appendChild(existingSibling);
      desktopCol.appendChild(desktopCards);
      tradingShadow.appendChild(desktopCol);

      await initAllAccountsUI();

      const container = tradingShadow.getElementById('balance-uploader-container');
      expect(container).not.toBeNull();
      expect(desktopCards.contains(container)).toBe(false);
      expect(desktopCards.previousElementSibling).toBe(container);
      expect(existingSibling.nextElementSibling).toBe(container);
      expect(mobileCol.contains(container)).toBe(false);

      // Second call reuses existing container inside Shadow DOM without duplicating
      await initAllAccountsUI();
      expect(tradingShadow.querySelectorAll('#balance-uploader-container')).toHaveLength(1);

      // Simulate Angular re-rendering the column (detaching container and replacing target)
      desktopCol.remove();
      const newDesktopCol = document.createElement('div');
      newDesktopCol.className = 'col-12 col-lg-4 pl-lg-40 mt-lg-0';
      const newDesktopCards = document.createElement('app-content-cards-container');
      newDesktopCards.setAttribute('placement', 'home_sidebar');
      newDesktopCards.className = 'd-none d-lg-block mt-32 mb-16';
      newDesktopCol.appendChild(newDesktopCards);
      tradingShadow.appendChild(newDesktopCol);

      // Allow MutationObserver microtask to fire
      await Promise.resolve();
      expect(newDesktopCards.previousElementSibling).toBe(container);

      // Navigating away from all-accounts page disconnects observer
      utilsModule.isQuestradeAllAccountsPage.mockReturnValue(false);
      container.remove();
      await Promise.resolve();
      expect(newDesktopCol.contains(container)).toBe(false);
    });

    test('waits via polling until target appears inside Shadow DOM', async () => {
      vi.useFakeTimers();

      const shell = document.createElement('investing-shell-root');
      const shellShadow = shell.attachShadow({ mode: 'open' });
      document.body.appendChild(shell);

      const promise = initAllAccountsUI();

      // Mount target after one poll interval
      await vi.advanceTimersByTimeAsync(200);
      const desktopCards = document.createElement('app-content-cards-container');
      desktopCards.setAttribute('placement', 'home_sidebar');
      desktopCards.className = 'd-none d-lg-block';
      shellShadow.appendChild(desktopCards);

      await vi.advanceTimersByTimeAsync(200);
      await promise;

      const container = shellShadow.getElementById('balance-uploader-container');
      expect(container).not.toBeNull();
      expect(desktopCards.previousElementSibling).toBe(container);

      vi.useRealTimers();
    });

    test('moves existing container from single-account sidebar to home_sidebar when navigating back to all accounts', async () => {
      const shell = document.createElement('investing-shell-root');
      const shellShadow = shell.attachShadow({ mode: 'open' });
      const rightCol = document.createElement('div');
      rightCol.className = 'col-12 col-lg-4';
      const generalSidebar = document.createElement('app-general-account-sidebar');
      rightCol.appendChild(generalSidebar);
      shellShadow.appendChild(rightCol);
      document.body.appendChild(shell);

      // First on single-account page -> container placed before app-general-account-sidebar
      utilsModule.isQuestradeAllAccountsPage.mockReturnValue(false);
      await initSingleAccountUI();
      const container = shellShadow.getElementById('balance-uploader-container');
      expect(generalSidebar.previousElementSibling).toBe(container);

      // Navigate back to all-accounts page where home_sidebar is present
      const desktopCards = document.createElement('app-content-cards-container');
      desktopCards.setAttribute('placement', 'home_sidebar');
      desktopCards.className = 'd-none d-lg-block';
      rightCol.appendChild(desktopCards);

      utilsModule.isQuestradeAllAccountsPage.mockReturnValue(true);
      await initAllAccountsUI();

      expect(desktopCards.previousElementSibling).toBe(container);
    });

    test('injects right before standalone .content-cards-container[data-placement="home_sidebar"]', async () => {
      const column = document.createElement('div');
      const cards = document.createElement('div');
      cards.className = 'content-cards-container';
      cards.setAttribute('data-placement', 'home_sidebar');
      column.appendChild(cards);
      document.body.appendChild(column);

      await initAllAccountsUI();

      const container = document.getElementById('balance-uploader-container');
      expect(container).not.toBeNull();
      expect(cards.previousElementSibling).toBe(container);
    });

    test('does nothing when isQuestradeAllAccountsPage returns false', async () => {
      const { isQuestradeAllAccountsPage } = utilsModule;
      isQuestradeAllAccountsPage.mockReturnValue(false);

      const cardsHost = document.createElement('app-content-cards-container');
      cardsHost.setAttribute('placement', 'home_sidebar');
      document.body.appendChild(cardsHost);

      await initAllAccountsUI();

      expect(document.getElementById('balance-uploader-container')).toBeNull();
    });

    test('shows toast and returns early when home_sidebar content-cards-container is never found', async () => {
      const toast = toastModule.default;

      vi.useFakeTimers();

      const promise = initAllAccountsUI();
      await vi.advanceTimersByTimeAsync(30000);
      await promise;

      expect(toast.show).toHaveBeenCalledWith(
        'UI element not found - please refresh the page',
        'warning',
      );

      vi.useRealTimers();
    });
  });
});