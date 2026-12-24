/**
 * Main entry point for the Monarch uploader userscript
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
import { clearSavedCategoryMappings } from './mappers/category';
import { migrateAllLegacyStorage } from './services/common/legacyMigration';
import stateManager from './core/state';
import { registerIntegration, getIntegration, getIntegrationForHostname } from './core/integrationRegistry';
import { createGMHttpClient } from './core/httpClient';
import { createGMStorageAdapter } from './core/storageAdapter';
import { AVAILABLE_INTEGRATIONS } from './integrations';
import type { IntegrationAuth, IntegrationModule } from './integrations/types';

// Import API clients
import monarchApi from './api/monarch';
import { setupTokenMonitoring as setupWealthsimpleTokenMonitoring, checkAuth as checkWealthsimpleAuth } from './api/wealthsimple';

// Import UI components
import { initTheme } from './ui/theme';
import { initWealthsimpleUI } from './ui/wealthsimple/uiManager';
import { initGenericUI } from './ui/generic/uiManager';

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
    debugLog('Initializing Monarch uploader...');

    // Register Tampermonkey menu commands
    GM_registerMenuCommand('Clear All Cached Data', clearAllGmStorage);
    GM_registerMenuCommand('Clear Transaction Upload History', clearTransactionUploadHistory);
    GM_registerMenuCommand('Clear Account Mapping', clearAccountMapping);
    GM_registerMenuCommand('Clear Last Uploaded Date', clearLastUploadedDate);
    GM_registerMenuCommand('Clear Category Mappings', clearSavedCategoryMappings);

    // Run eager migration of all legacy storage keys to configStore
    migrateAllLegacyStorage();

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
      // Small delay to let the page initialize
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