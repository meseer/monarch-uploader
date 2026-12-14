/**
 * Main entry point for the Questrade to Monarch balance uploader userscript
 * This file is the entry point for the Vite build process
 * It imports all modules and initializes the application
 */

declare function GM_registerMenuCommand(name: string, callback: () => void): void;
declare function GM_getValue(key: string, defaultValue?: unknown): unknown;

// Import core modules
import authService from './services/auth';
import {
  debugLog,
  clearAllGmStorage,
  clearTransactionUploadHistory,
  clearAccountMapping,
  clearLastUploadedDate,
} from './core/utils';
import { isHostnameMatch } from './core/domainMatch';
import { startTabSuspensionMonitor } from './core/tabSuspension';
import { clearSavedCategoryMappings } from './mappers/category';
import { migrateAllLegacyStorage } from './services/common/legacyMigration';
import stateManager from './core/state';
import navigationManager from './core/navigation';
import { registerIntegration, getIntegration, getIntegrationForHostname } from './core/integrationRegistry';
import { createGMHttpClient } from './core/httpClient';
import { createGMStorageAdapter } from './core/storageAdapter';
import { AVAILABLE_INTEGRATIONS } from './integrations';
import type { IntegrationAuth, IntegrationModule } from './integrations/types';

// Import API clients
import { checkTokenStatus } from './api/questrade';
import monarchApi from './api/monarch';
import { setupTokenMonitoring, checkTokenStatus as checkCanadaLifeTokenStatus, loadCanadaLifeAccounts } from './api/canadalife';
import { setupTokenMonitoring as setupWealthsimpleTokenMonitoring, checkAuth as checkWealthsimpleAuth } from './api/wealthsimple';

// Import UI components
import { initTheme } from './ui/theme';
import toast from './ui/toast';
import { initUI, updateStatusIndicators } from './ui/questrade/uiManager';
import { initCanadaLifeUI } from './ui/canadalife/uiManager';
import { initWealthsimpleUI } from './ui/wealthsimple/uiManager';
import { initGenericUI } from './ui/generic/uiManager';
import { loadCurrentAccountInfo } from './services/questrade/account';

// Main IIFE - application entry point
(function initMonarchUploader() {
  // The header's run-at is document-start only so that an integration that
  // captures credentials from the page's own requests (Rogers Bank) can hook
  // them before the page's first API request; those are made while the page
  // boots. Only that integration's auth monitoring runs this early: everything
  // below starts at the point document-idle used to start the whole script, on
  // every site.
  const siteIntegration = findSiteIntegration(window.location.hostname);
  const siteAuth = siteIntegration ? startSiteAuthMonitoring(siteIntegration) : null;

  runWhenDocumentIdle(startMonarchUploader);

  /**
   * The modular integration whose site this page is on, if any
   */
  function findSiteIntegration(hostname: string): IntegrationModule | null {
    return AVAILABLE_INTEGRATIONS.find((integration) => integration.manifest.matchDomains
      .some((domain) => isHostnameMatch(hostname, domain))) ?? null;
  }

  /**
   * Create the site integration's auth handler and start its monitoring, at
   * document-start. The same handler is registered later.
   */
  function startSiteAuthMonitoring(integration: IntegrationModule): IntegrationAuth | null {
    try {
      const auth = integration.createAuth(createGMStorageAdapter());
      if (typeof auth.setupMonitoring === 'function') auth.setupMonitoring();
      return auth;
    } catch (error) {
      debugLog(`Error starting ${integration.manifest.id} auth monitoring:`, error);
      return null;
    }
  }

  /**
   * Run a callback where run-at document-idle used to start the script:
   * once DOMContentLoaded has been dispatched to the page's own listeners.
   * Runs it straight away if the script was injected after that point.
   */
  function runWhenDocumentIdle(callback: () => void): void {
    if (document.readyState !== 'loading') {
      callback();
      return;
    }
    document.addEventListener('DOMContentLoaded', () => {
      setTimeout(callback, 0);
    }, { once: true });
  }

  /**
   * Start the uploader: unchanged from when this was the IIFE body under
   * run-at document-idle.
   */
  function startMonarchUploader(): void {
    debugLog('Initializing Questrade to Monarch balance uploader...');

    // Register Tampermonkey menu commands
    GM_registerMenuCommand('Clear All Cached Data', clearAllGmStorage);
    GM_registerMenuCommand('Clear Transaction Upload History', clearTransactionUploadHistory);
    GM_registerMenuCommand('Clear Account Mapping', clearAccountMapping);
    GM_registerMenuCommand('Clear Last Uploaded Date', clearLastUploadedDate);
    GM_registerMenuCommand('Clear Category Mappings', clearSavedCategoryMappings);

    // Run eager migration of all legacy storage keys to configStore
    migrateAllLegacyStorage();

    // Notice when the computer sleeps or the browser freezes this page, so a
    // sync can warn that the userscript manager may drop what it saves.
    startTabSuspensionMonitor();

    // Register modular integrations in the runtime registry
    // This must happen before any UI renders so settings tabs and
    // connection-status checks can discover registered modules.
    const httpClient = createGMHttpClient();
    const storage = createGMStorageAdapter();
    AVAILABLE_INTEGRATIONS.forEach((integration) => {
      registerIntegration({
        manifest: integration.manifest,
        api: integration.createApi(httpClient, storage),
        auth: integration === siteIntegration && siteAuth ? siteAuth : integration.createAuth(storage),
        injectionPoint: integration.injectionPoint,
        monarchMapper: integration.monarchMapper || null,
        syncHooks: integration.syncHooks || null,
      });
    });

    // Initialize the application once the DOM is ready

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => {
        initApp();
      });
    } else {
      // Small delay to ensure Questrade has initialized
      setTimeout(() => {
        initApp();
      }, 1000);
    }

    debugLog('Script loaded successfully');
  }

  /**
   * Main application initialization
   */
  function initApp(): void {
    // Initialize theme system early (before any UI renders)
    // This injects CSS custom properties that all components rely on
    initTheme();

    // Check which site we're on and take appropriate action
    if (isHostnameMatch(window.location.hostname, 'monarch.com')) {
      debugLog('Running on Monarch site');
      // Set up token capture on Monarch's site
      monarchApi.setupTokenCapture();
      return; // Exit early - nothing else to do on Monarch's site
    }

    // When running on Questrade, initialize the full application
    if (isHostnameMatch(window.location.hostname, 'questrade.com')) {
      debugLog('Running on Questrade site');

      // Initialize components
      initializeApp();

      // Fast initial polling for auth token detection after login
      // Check every 500ms for the first 5 seconds, then fall back to 10s interval
      startQuestradeAuthPolling();
      return;
    }

    // When running on CanadaLife, initialize CanadaLife application
    if (isHostnameMatch(window.location.hostname, 'canadalife.com')) {
      debugLog('Running on CanadaLife site');

      // Initialize CanadaLife components
      initializeCanadaLifeApp();

      // Set up periodic status checks
      setInterval(checkCanadaLifeStatus, 10000); // Check every 10 seconds
      return;
    }

    // Modular integrations (registry-driven) detected via manifest matchDomains
    const modularMatch = getIntegrationForHostname(window.location.hostname);
    if (modularMatch) {
      debugLog(`Running on modular integration site: ${modularMatch.manifest.displayName}`);
      initializeModularIntegrationApp(modularMatch.manifest.id);
      initializeMonarchCredentialMonitoring();
      return;
    }

    // When running on Wealthsimple, initialize Wealthsimple application
    if (isHostnameMatch(window.location.hostname, 'wealthsimple.com')) {
      debugLog('Running on Wealthsimple site');

      // Initialize Wealthsimple components
      initializeWealthsimpleApp();

      // Set up periodic status checks
      setInterval(checkWealthsimpleStatus, 10000); // Check every 10 seconds
      return;
    }

    debugLog('Running on unsupported site:', window.location.hostname);
  }

  /**
   * Initialize the application components
   */
  function initializeApp(): void {
    try {
      debugLog('Initializing application components...');

      // Start navigation monitoring for account switching
      navigationManager.startMonitoring();

      // Check auth status immediately
      checkStatus();

      // Initialize UI
      initUI()
        .then(() => debugLog('UI initialized successfully'))
        .catch((err) => debugLog('Error initializing UI:', err));

      // Load current account info if on an account page
      if (window.location.pathname.match(/\/accounts\/([^/]+)/)) {
        loadCurrentAccountInfo()
          .then((account: Record<string, unknown> | null) => {
            if (account) {
              debugLog('Current account loaded:', (account.nickname || account.name) as string);
            }
          })
          .catch((err: unknown) => debugLog('Error loading account info:', err));
      }

      // Show initialization toast
      toast.show('Balance Uploader initialized', 'debug', 2000);
    } catch (error) {
      debugLog('Error initializing application:', error);
    }
  }

  /**
   * Check if the current Canada Life page is a valid app page (under /s/*)
   * Login and loading pages (e.g., /sign-in, /secur/frontdoor.jsp) should be skipped
   * @returns True if on a valid app page
   */
  function isCanadaLifeAppPage(): boolean {
    return window.location.pathname.startsWith('/s/');
  }

  /**
   * Initialize CanadaLife application components
   */
  function initializeCanadaLifeApp(): void {
    try {
      debugLog('Initializing CanadaLife application components...');

      // Set up token monitoring (always runs, even on login pages)
      setupTokenMonitoring();

      // Check auth status immediately (always runs)
      checkCanadaLifeStatus();

      // Only load accounts and initialize UI on valid app pages (under /s/*)
      // Login pages (/sign-in) and loading pages (/secur/frontdoor.jsp) don't have
      // the auth token or navigation elements yet
      if (isCanadaLifeAppPage()) {
        debugLog('On Canada Life app page, initializing fully');
        initializeCanadaLifeAppPage();
      } else {
        debugLog('On Canada Life login/loading page, deferring initialization until navigation to /s/*');
        waitForCanadaLifeAppPage();
      }
    } catch (error) {
      debugLog('Error initializing CanadaLife application:', error);
    }
  }

  /**
   * Initialize Canada Life account loading and UI (only on /s/* pages)
   */
  function initializeCanadaLifeAppPage(): void {
    // Pre-load accounts from API with retry logic.
    // The Canada Life backend session may not be ready immediately after
    // navigation to /s/*, so we retry with exponential backoff silently.
    preloadCanadaLifeAccountsWithRetry();

    // Initialize CanadaLife UI
    initCanadaLifeUI()
      .then(() => debugLog('CanadaLife UI initialized successfully'))
      .catch((err) => debugLog('Error initializing CanadaLife UI:', err));
  }

  /**
   * Pre-load Canada Life accounts with exponential backoff.
   * Retries silently up to MAX_RETRIES times; only shows an error toast
   * on the final failed attempt so the user isn't spammed during page load.
   */
  async function preloadCanadaLifeAccountsWithRetry(): Promise<void> {
    const MAX_RETRIES = 4;
    const BACKOFF_DELAYS_MS = [2000, 4000, 8000]; // delays between retries

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      const isLastAttempt = attempt === MAX_RETRIES;
      try {
        const accounts = await loadCanadaLifeAccounts({
          forceRefresh: true,
          silent: !isLastAttempt, // only show toasts on the final attempt
        });
        debugLog(`Pre-loaded ${accounts.length} Canada Life accounts (attempt ${attempt}/${MAX_RETRIES})`);
        return; // success — stop retrying
      } catch (err: unknown) {
        debugLog(`Pre-load Canada Life accounts attempt ${attempt}/${MAX_RETRIES} failed:`, err);
        if (!isLastAttempt) {
          const delay = BACKOFF_DELAYS_MS[attempt - 1];
          debugLog(`Retrying in ${delay}ms...`);
          await new Promise((resolve) => { setTimeout(resolve, delay); });
        }
        // On last attempt the error toast is shown by loadCanadaLifeAccounts
        // itself (silent=false). We just log here — this is non-fatal.
      }
    }
    debugLog('All pre-load attempts for Canada Life accounts exhausted; accounts will load on next sync');
  }

  /**
   * Poll for navigation from login/loading page to a valid /s/* app page.
   * Once detected, runs full initialization and stops polling.
   */
  function waitForCanadaLifeAppPage(): void {
    let hasInitialized = false;

    const pollInterval = setInterval(() => {
      if (hasInitialized) return;

      if (isCanadaLifeAppPage()) {
        hasInitialized = true;
        clearInterval(pollInterval);
        debugLog('Canada Life navigated to app page, initializing now');
        initializeCanadaLifeAppPage();
      }
    }, 1000); // Check every 1 second

    // Safety timeout: stop polling after 5 minutes
    setTimeout(() => {
      if (!hasInitialized) {
        clearInterval(pollInterval);
        debugLog('Timeout waiting for Canada Life app page navigation (5 min)');
      }
    }, 300000);
  }

  /**
   * Start fast initial polling for Questrade auth, then fall back to slow interval.
   * Checks every 500ms for the first 5 seconds (10 fast checks), stopping early
   * once the token is found. Then switches to a 10-second interval for ongoing monitoring.
   */
  function startQuestradeAuthPolling(): void {
    let tokenFound = false;
    let fastCheckCount = 0;
    const MAX_FAST_CHECKS = 10;
    const FAST_INTERVAL_MS = 500;
    const SLOW_INTERVAL_MS = 10000;

    // Immediate first check
    checkStatus();
    tokenFound = !!stateManager.getState().auth.questrade.token;

    if (!tokenFound) {
      const fastInterval = setInterval(() => {
        fastCheckCount += 1;
        checkStatus();
        tokenFound = !!stateManager.getState().auth.questrade.token;

        if (tokenFound || fastCheckCount >= MAX_FAST_CHECKS) {
          clearInterval(fastInterval);
          if (tokenFound) {
            debugLog(`Questrade token detected after ${fastCheckCount} fast checks (${fastCheckCount * FAST_INTERVAL_MS}ms)`);
          } else {
            debugLog('Questrade token not found during fast polling, switching to slow interval');
          }
          // Start the slow interval for ongoing monitoring
          setInterval(checkStatus, SLOW_INTERVAL_MS);
        }
      }, FAST_INTERVAL_MS);
    } else {
      debugLog('Questrade token found immediately');
      // Start the slow interval for ongoing monitoring
      setInterval(checkStatus, SLOW_INTERVAL_MS);
    }
  }

  /**
   * Check auth status and update UI (Questrade)
   */
  function checkStatus(): void {
    try {
      // Check Questrade token status
      checkTokenStatus();

      // Check Monarch session credentials
      loadMonarchCredentials();

      // Update UI with status
      const { indicators } = stateManager.getState().ui;
      updateStatusIndicators(indicators as unknown as Parameters<typeof updateStatusIndicators>[0]);
    } catch (error) {
      debugLog('Error checking status:', error);
    }
  }

  /**
   * Check auth status for CanadaLife
   */
  function checkCanadaLifeStatus(): void {
    try {
      // Check CanadaLife token status
      checkCanadaLifeTokenStatus();

      // Check Monarch session credentials
      loadMonarchCredentials();
    } catch (error) {
      debugLog('Error checking CanadaLife status:', error);
    }
  }

  /**
   * Initialize a modular integration (registry-driven).
   * Detects the integration via manifest matchDomains, then bootstraps
   * the generic UI manager with the registered integration data.
   * @param integrationId - The integration ID from the registry
   */
  function initializeModularIntegrationApp(integrationId: string): void {
    try {
      debugLog(`Initializing modular integration: ${integrationId}...`);

      const reg = getIntegration(integrationId);
      if (!reg) {
        debugLog(`Integration ${integrationId} not found in registry`);
        return;
      }

      // Use the generic UI manager - all institution-specific data comes from the registry entry.
      // The registry's IntegrationApi type is narrower than the generic UI's ApiClient type;
      // this cast preserves the pre-existing (untyped require) behaviour until they are unified.
      initGenericUI(reg as unknown as Parameters<typeof initGenericUI>[0])
        .then(() => debugLog(`${integrationId} UI initialized successfully`))
        .catch((err: unknown) => debugLog(`Error initializing ${integrationId} UI:`, err));
    } catch (error) {
      debugLog(`Error initializing modular integration ${integrationId}:`, error);
    }
  }

  /**
   * Initialize Wealthsimple application components
   */
  function initializeWealthsimpleApp(): void {
    try {
      debugLog('Initializing Wealthsimple application components...');

      // Set up token monitoring
      setupWealthsimpleTokenMonitoring();

      // Check auth status immediately
      checkWealthsimpleStatus();

      // Initialize Wealthsimple UI
      initWealthsimpleUI()
        .then(() => debugLog('Wealthsimple UI initialized successfully'))
        .catch((err) => debugLog('Error initializing Wealthsimple UI:', err));
    } catch (error) {
      debugLog('Error initializing Wealthsimple application:', error);
    }
  }

  /**
   * Check auth status for Wealthsimple
   */
  function checkWealthsimpleStatus(): void {
    try {
      // Check Wealthsimple auth status
      checkWealthsimpleAuth();

      // Check Monarch session credentials
      loadMonarchCredentials();
    } catch (error) {
      debugLog('Error checking Wealthsimple status:', error);
    }
  }

  /**
   * Load Monarch session credentials into state.
   * Reads CSRF token and session expiry from GM storage.
   */
  function loadMonarchCredentials(): void {
    const credentials = authService.getMonarchCredentials();
    if (credentials) {
      stateManager.setMonarchAuth({
        csrfToken: credentials.csrfToken,
        sessionExpiresAt: credentials.sessionExpiresAt,
      });
    } else {
      stateManager.setMonarchAuth(null);
    }
  }

  /**
   * Initialize Monarch credential monitoring with event-driven detection
   */
  function initializeMonarchCredentialMonitoring(): void {
    try {
      // Check initial Monarch credential state
      loadMonarchCredentials();

      // Set up periodic check for credential changes (GM storage doesn't emit events cross-tab)
      setInterval(() => {
        loadMonarchCredentials();
      }, 10000);

      debugLog('Monarch credential monitoring initialized');
    } catch (error) {
      debugLog('Error initializing Monarch credential monitoring:', error);
    }
  }
}());