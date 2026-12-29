/**
 * Generic UI Manager for Modular Integrations
 *
 * Provides a fully parameterized UI manager that works for any integration
 * registered in the integration registry. All institution-specific data is
 * read from the registry entry (manifest, injectionPoint, api, syncHooks).
 *
 * Handles:
 * - SPA navigation monitoring (hash-based and path-based)
 * - DOM injection target detection and container creation
 * - Connection probing via the integration API
 * - Upload flow via the generic syncOrchestrator
 * - Connection status display
 *
 * @module ui/generic/uiManager
 */

import { debugLog, formatDaysAgoLocal } from '../../core/utils';
import { openSetupBeforeSync, openSetupForSync } from '../components/setupCopy';
import { openSetupForSettings } from '../components/setupHome';
import toast from '../toast';
import { showSettingsModal } from '../components/settingsModal';
import { createConnectionStatus, updateInstitutionStatus, updateMonarchStatus } from './components/connectionStatus';
import { createUploadButton, UPLOAD_BUTTON_LABEL } from './components/uploadButton';
import { withBusyOverlay } from '../components/busyOverlay';
import { openSyncDialog } from '../components/syncDialog';
import { createMonarchLoginLink, ensureMonarchAuthentication } from '../components/monarchLoginLink';
import { createVersionBadge } from '../components/versionBadge';
import { syncAccountsTogether } from '../../services/common/multiAccountSync';
import { isSetupMissing } from '../../services/setup/setupCopy';
import { describeProblem, shareSyncOutcome } from '../../services/syncReport';
import authService from '../../services/auth';
import accountService from '../../services/common/accountService';
import { createExpiryLabel } from './components/sessionExpiry';
import { findTarget, insertElement, type InjectionTarget } from './injection';
import { addStylesheet, ensureLayoutStyles } from './layoutStyles';
import { areAllAccountsClosed, planClosures, type ClosurePlan } from '../../services/common/accountClosure';
import { showDatePickerPromise } from '../components/datePicker';
import type {
  AccountClosurePolicy,
  AccountGroup,
  DescribeMissingAccountsHook,
  IsAccountClosedHook,
  InjectionContainerStyle,
  InjectionSelector,
  IntegrationUIExtensions,
} from '../../integrations/types';
import { handleAsync } from '../handleAsync';

// ──────────────────────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────────────────────

interface PageMode {
  id: string;
  urlPattern: RegExp;
  selectors?: InjectionSelector[];
  containerStyle?: InjectionContainerStyle;
  layout?: 'stacked' | 'bar' | 'compact' | 'inline';
  uploadLabel?: string;
  selectAccounts?: (accounts: AccountSummary[], url: string) => AccountSummary[];
}

interface InjectionPoint {
  containerId: string;
  selectors: InjectionSelector[];
  pageModes?: PageMode[];
  skipPatterns?: RegExp[];
  containerStyle?: InjectionContainerStyle;
  customCss?: string;
  shadowDom?: boolean;
  restoreWhenRemoved?: boolean;
}

interface Manifest {
  id: string;
  displayName: string;
  shortName?: string;
  brandColor: string;
  accountKeyName?: string;
  accountClosure?: AccountClosurePolicy;
  uiExtensions?: IntegrationUIExtensions;
}

interface AccountSummary {
  accountId?: string;
  displayName?: string;
  endingIn?: string;
  [key: string]: unknown;
}

interface SyncHooks {
  describeMissingAccounts?: DescribeMissingAccountsHook;
  isAccountClosed?: IsAccountClosedHook;
  [key: string]: unknown;
}

interface ApiClient {
  getAccountsSummary: () => Promise<AccountSummary[]>;
  /**
   * Optional cheap session check that throws when signed out. When present the
   * UI shows the upload button at once and discovers accounts on click, instead
   * of waiting for a full account discovery before anything appears.
   */
  checkConnection?: () => Promise<void>;
  [key: string]: unknown;
}

interface RegistryEntry {
  manifest: Manifest;
  injectionPoint: InjectionPoint;
  api: ApiClient;
  syncHooks: SyncHooks;
  auth?: { onStatusChange?: (listener: () => void) => () => void; checkStatus?: () => Record<string, unknown> } | null;
  [key: string]: unknown;
}

interface UIState {
  cachedAccounts: AccountSummary[];
  institutionConnected: boolean;
  navigationManager: GenericNavigationManager | null;
  initGeneration: number;
  cancelInitialObserver: (() => void) | null;
  /** Label shown while an upload runs; null when idle. Outlives any one button element. */
  uploadBusyLabel: string | null;
  /** Width of the idle button, kept while busy so the button doesn't shrink */
  uploadButtonWidth: number | null;
  /** Whether the UI listens to the auth handler's status changes */
  authListenerAttached: boolean;
  /** Whether the UI keeps the session countdown up to date */
  countdownRunning: boolean;
  /** The injected container; `document.getElementById` cannot reach it inside a shadow root */
  container: HTMLElement | null;
}

// ──────────────────────────────────────────────────────────────
// Per-integration UI state
// ──────────────────────────────────────────────────────────────

/** How often the session countdown is updated */
const COUNTDOWN_INTERVAL_MS = 10000;

/**
 * Holds per-integration runtime UI state.
 * Keyed by integrationId to support multiple simultaneous integrations
 * (unlikely in practice but architecturally clean).
 */
const uiStateMap = new Map<string, UIState>();

/**
 * Get or create UI state for an integration
 */
function getUIState(integrationId: string): UIState {
  if (!uiStateMap.has(integrationId)) {
    uiStateMap.set(integrationId, {
      cachedAccounts: [],
      institutionConnected: false,
      navigationManager: null,
      initGeneration: 0,
      cancelInitialObserver: null,
      uploadBusyLabel: null,
      uploadButtonWidth: null,
      authListenerAttached: false,
      countdownRunning: false,
      container: null,
    });
  }
  return uiStateMap.get(integrationId) as UIState;
}

/** Whether the navigation monitor injects the UI, also again after the site drops it */
const restoresUI = ({ shadowDom, restoreWhenRemoved }: InjectionPoint): boolean =>
  Boolean(shadowDom || restoreWhenRemoved);

/** The injected container while it is in the page, inside a shadow root or not */
function getUIContainer(state: UIState, containerId: string): HTMLElement | null {
  return state.container?.isConnected ? state.container : document.getElementById(containerId);
}

/** An element of the injected UI by ID, inside a shadow root or not */
function getUIElement(state: UIState, id: string): HTMLElement | null {
  const inContainer = state.container?.isConnected ? state.container.querySelector<HTMLElement>(`#${id}`) : null;
  return inContainer ?? document.getElementById(id);
}

// ──────────────────────────────────────────────────────────────
// SPA Navigation Manager
// ──────────────────────────────────────────────────────────────

/**
 * Generic SPA navigation manager.
 * Handles both hash-based routing (Angular) and path-based routing (React/Vue).
 */
class GenericNavigationManager {
  registryEntry: RegistryEntry;
  injectionPoint: InjectionPoint;
  containerId: string;
  currentUrl: string;
  currentPageModeId: string | null;
  isInitialized: boolean;
  pollInterval: ReturnType<typeof setInterval> | null;
  uiInitialized: boolean;
  reinitializingPromise: Promise<void> | null;
  logPrefix: string;

  constructor(registryEntry: RegistryEntry) {
    this.registryEntry = registryEntry;
    this.injectionPoint = registryEntry.injectionPoint;
    this.containerId = this.injectionPoint.containerId;
    this.currentUrl = window.location.href;
    this.currentPageModeId = getActivePageMode(this.injectionPoint)?.id || null;
    this.isInitialized = false;
    this.pollInterval = null;
    this.uiInitialized = false;
    this.reinitializingPromise = null;
    this.logPrefix = `[${registryEntry.manifest.displayName}]`;
  }

  /** Start monitoring navigation changes */
  startMonitoring(): void {
    if (this.isInitialized) return;

    debugLog(`${this.logPrefix} Starting navigation monitoring...`);

    // Listen for hash changes (Angular SPAs)
    // handleNavigation catches its own errors; its promise never rejects
    window.addEventListener('hashchange', () => {
      void this.handleNavigation();
    });

    // Listen for popstate (React/Vue SPAs)
    window.addEventListener('popstate', () => {
      void this.handleNavigation();
    });

    // Poll for URL changes (catches programmatic navigation)
    this.pollInterval = setInterval(() => {
      const newUrl = window.location.href;
      if (newUrl !== this.currentUrl) {
        this.currentUrl = newUrl;
        void this.handleNavigation();
      } else if (restoresUI(this.injectionPoint)) {
        this.restoreMissingUI();
      }
    }, 500);

    this.isInitialized = true;
  }

  /** Inject the UI when its target is in the page but the UI is not (first render, or a re-render) */
  restoreMissingUI(): void {
    if (this.reinitializingPromise !== null || this.hasUIContainer() || !this.shouldShowUI()) return;
    if (!findInjectionTarget(this.injectionPoint)) return;
    debugLog(`${this.logPrefix} UI missing from the page, injecting it`);
    this.reinitializeUI().catch((error) => debugLog(`${this.logPrefix} Could not inject the UI:`, error));
  }

  /** Stop monitoring */
  stopMonitoring(): void {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
    this.isInitialized = false;
    debugLog(`${this.logPrefix} Navigation monitoring stopped`);
  }

  /** Handle a navigation event */
  async handleNavigation(): Promise<void> {
    try {
      this.currentUrl = window.location.href;
      const url = window.location.hash || window.location.pathname;
      debugLog(`${this.logPrefix} Navigation detected:`, url);

      const shouldShow = this.shouldShowUI();
      const hasUI = this.hasUIContainer();
      const newPageModeId = getActivePageMode(this.injectionPoint)?.id || null;
      const pageModeChanged = newPageModeId !== this.currentPageModeId;
      this.currentPageModeId = newPageModeId;

      if (shouldShow && pageModeChanged && hasUI) {
        debugLog(`${this.logPrefix} Page mode changed, re-injecting UI at new target`);
        this.cleanupUI();
        await this.reinitializeUI();
      } else if (shouldShow && !hasUI) {
        debugLog(`${this.logPrefix} Re-initializing UI after navigation`);
        await this.reinitializeUI();
      } else if (!shouldShow && hasUI) {
        debugLog(`${this.logPrefix} Cleaning up UI after navigation away`);
        this.cleanupUI();
      }
    } catch (error) {
      debugLog(`${this.logPrefix} Error handling navigation:`, error);
    }
  }

  /** Reinitialize UI after SPA navigation (deduplicated across concurrent triggers) */
  async reinitializeUI(): Promise<void> {
    if (this.reinitializingPromise !== null) {
      debugLog(`${this.logPrefix} Re-initialization already in progress, skipping duplicate trigger`);
      return this.reinitializingPromise;
    }

    const state = getUIState(this.registryEntry.manifest.id);
    if (state.cancelInitialObserver) {
      state.cancelInitialObserver();
    }

    this.reinitializingPromise = (async () => {
      try {
        await waitForTargetElementAsync(this.injectionPoint, this.logPrefix);
        if (!this.shouldShowUI()) return;
        const container = createUIContainer(this.registryEntry);
        if (container) {
          await initializeUIComponents(container, this.registryEntry);
          this.uiInitialized = true;
          debugLog(`${this.logPrefix} UI re-initialized after navigation`);
        }
      } catch (error) {
        debugLog(`${this.logPrefix} Error reinitializing UI:`, error);
      } finally {
        this.reinitializingPromise = null;
      }
    })();

    return this.reinitializingPromise;
  }

  /**
   * Determine if UI should be shown based on current URL
   */
  shouldShowUI(): boolean {
    const url = window.location.hash || window.location.pathname;
    // Check skip patterns first
    if (this.injectionPoint.skipPatterns?.some((p) => p.test(url))) {
      return false;
    }
    // Check if any page mode matches
    return this.injectionPoint.pageModes?.some((mode) => mode.urlPattern.test(url)) ?? false;
  }

  hasUIContainer(): boolean {
    return getUIContainer(getUIState(this.registryEntry.manifest.id), this.containerId) !== null;
  }

  /** Remove UI container */
  cleanupUI(): void {
    const container = getUIContainer(getUIState(this.registryEntry.manifest.id), this.containerId);
    if (container) {
      container.remove();
      this.uiInitialized = false;
      debugLog(`${this.logPrefix} UI container cleaned up`);
    }
  }
}

// ──────────────────────────────────────────────────────────────
// Connection Probing
// ──────────────────────────────────────────────────────────────

/**
 * Probe institution API connectivity by fetching accounts summary.
 * Updates the integration's UI state (cachedAccounts, institutionConnected).
 */
async function probeConnection(registryEntry: RegistryEntry): Promise<boolean> {
  const { manifest, api } = registryEntry;
  const state = getUIState(manifest.id);
  const logPrefix = `[${manifest.displayName}]`;

  try {
    if (api.checkConnection) {
      await api.checkConnection();
      state.institutionConnected = true;
      debugLog(`${logPrefix} Probe: connected (accounts are discovered on upload)`);
      return true;
    }

    const accounts = await api.getAccountsSummary();
    state.cachedAccounts = accounts;
    state.institutionConnected = true;
    debugLog(`${logPrefix} Probe: connected, found`, accounts.length, 'account(s)');
    return true;
  } catch (error) {
    state.institutionConnected = false;
    state.cachedAccounts = [];
    debugLog(`${logPrefix} Probe: API call failed:`, (error as Error).message);
    return false;
  }
}

// ──────────────────────────────────────────────────────────────
// Injection Target Detection
// ──────────────────────────────────────────────────────────────

/**
 * Get the active page mode based on current URL
 */
function getActivePageMode(injectionPoint: InjectionPoint): PageMode | null {
  const url = window.location.hash || window.location.pathname;
  return injectionPoint.pageModes?.find((mode) => mode.urlPattern.test(url)) || null;
}

/**
 * Container style for the active page: the global style with the page mode's
 * overrides on top.
 */
function resolveContainerStyle(injectionPoint: InjectionPoint): InjectionContainerStyle {
  return { ...injectionPoint.containerStyle, ...getActivePageMode(injectionPoint)?.containerStyle };
}

/** The element the UI goes to on the current page, or null while it is not there */
function findInjectionTarget(injectionPoint: InjectionPoint): InjectionTarget | null {
  const pageMode = getActivePageMode(injectionPoint);
  return findTarget(
    pageMode?.selectors?.length ? pageMode.selectors : injectionPoint.selectors,
    injectionPoint.shadowDom,
  );
}

// ──────────────────────────────────────────────────────────────
// UI Container
// ──────────────────────────────────────────────────────────────

/**
 * Creates and inserts the main UI container at the configured injection target
 */
function createUIContainer(registryEntry: RegistryEntry): HTMLElement | null {
  const { manifest, injectionPoint } = registryEntry;
  const containerId = injectionPoint.containerId;
  const logPrefix = `[${manifest.displayName}]`;

  const injectionTarget = findInjectionTarget(injectionPoint);
  if (!injectionTarget) {
    debugLog(`${logPrefix} Could not find injection target element`);
    return null;
  }

  // Don't create twice
  const state = getUIState(manifest.id);
  let container = getUIContainer(state, containerId);
  if (container) return container;

  const style = resolveContainerStyle(injectionPoint);
  container = document.createElement('div');
  container.id = containerId;
  container.style.cssText = `
    position: relative;
    margin: ${style.margin || '20px 0'};
    padding: ${style.padding || '12px'};
    background: ${style.background || '#f8f9fa'};
    border: ${style.border || '1px solid #e0e0e0'};
    ${style.borderLeft ? `border-left: ${style.borderLeft};` : ''}
    border-radius: ${style.borderRadius || '8px'};
    font-family: ${style.fontFamily || '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'};
    font-size: 14px;
    box-shadow: ${style.boxShadow || '0 2px 4px rgba(0,0,0,0.1)'};
    max-width: ${style.maxWidth || '480px'};
    width: ${style.width || '100%'};
    box-sizing: border-box;
    overflow: hidden;
  `;

  const layout = getActivePageMode(injectionPoint)?.layout;
  if (layout === 'bar' || layout === 'compact' || layout === 'inline') {
    container.dataset.layout = layout;
    ensureLayoutStyles(containerId, manifest.id, layout, injectionTarget.element);
  }

  if (injectionPoint.customCss) {
    addStylesheet(`${containerId}-custom-style`, injectionPoint.customCss, injectionTarget.element);
  }

  // ── Header ──
  const header = document.createElement('div');
  header.id = `${manifest.id}-ui-header`;
  header.style.cssText = `
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 8px;
  `;

  const titleSection = document.createElement('div');
  titleSection.style.cssText = 'display: flex; flex-direction: column;';

  const titleRow = document.createElement('div');
  titleRow.style.cssText = 'display: flex; align-items: center; gap: 10px;';

  const title = document.createElement('div');
  title.id = `${manifest.id}-uploader-title`;
  title.textContent = 'Balance Uploader';
  title.style.cssText = `
    font-weight: 600;
    color: ${manifest.brandColor};
    font-size: 16px;
  `;
  titleRow.appendChild(title);

  titleRow.appendChild(createVersionBadge(manifest.id));

  const settingsButton = document.createElement('button');
  settingsButton.id = `${manifest.id}-settings-button`;
  settingsButton.innerHTML = '⚙️';
  settingsButton.title = 'Settings';
  settingsButton.style.cssText = `
    background: none;
    border: none;
    font-size: 14px;
    cursor: pointer;
    padding: 4px 6px;
    border-radius: 4px;
    color: #666;
    transition: background-color 0.2s;
  `;
  settingsButton.addEventListener('click', handleAsync('Could not open the settings', openSettings));
  settingsButton.addEventListener('mouseover', () => {
    settingsButton.style.backgroundColor = '#f0f0f0';
  });
  settingsButton.addEventListener('mouseout', () => {
    settingsButton.style.backgroundColor = 'transparent';
  });
  titleRow.appendChild(settingsButton);

  titleSection.appendChild(titleRow);

  const subtitle = document.createElement('div');
  subtitle.id = `${manifest.id}-uploader-subtitle`;
  subtitle.textContent = `${manifest.displayName} → Monarch Money`;
  subtitle.style.cssText = 'font-size: 12px; color: #666; font-weight: 500;';
  titleSection.appendChild(subtitle);

  header.appendChild(titleSection);
  container.appendChild(header);

  // Insert after the target element
  insertElement(container, injectionTarget.element, injectionTarget.insertMethod);
  state.container = container;

  const pageMode = getActivePageMode(injectionPoint);
  debugLog(`${logPrefix} UI container created at target on page mode:`, pageMode?.id || 'unknown');
  return container;
}

// ──────────────────────────────────────────────────────────────
// Upload Flow
// ──────────────────────────────────────────────────────────────

/** The upload button's label on the current page */
function getUploadLabel(injectionPoint: InjectionPoint): string {
  return getActivePageMode(injectionPoint)?.uploadLabel ?? UPLOAD_BUTTON_LABEL;
}

/**
 * Put the upload button into (or out of) its busy state. Updates the state and
 * whichever button is in the page right now, so it also works after the button
 * was rebuilt.
 */
function setUploadBusy(state: UIState, injectionPoint: InjectionPoint, label: string | null): void {
  const button = getUIElement(state, 'generic-upload-button') as HTMLButtonElement | null;

  // Remember the idle width the first time we go busy, so the shorter busy
  // labels can't shrink the button (and shift a right-aligned layout).
  if (label !== null && state.uploadButtonWidth === null && button) {
    state.uploadButtonWidth = button.offsetWidth || null;
  }
  state.uploadBusyLabel = label;
  if (label === null) state.uploadButtonWidth = null;

  if (!button) return;
  button.disabled = label !== null;
  button.textContent = label ?? getUploadLabel(injectionPoint);
  button.style.minWidth = label !== null && state.uploadButtonWidth ? `${state.uploadButtonWidth}px` : '';
  button.style.opacity = label !== null ? '0.6' : '';
  button.style.cursor = label !== null ? 'not-allowed' : 'pointer';

  ['generic-upload-from-date-button', 'generic-account-group-toggle'].forEach((id) => {
    const other = getUIElement(state, id) as HTMLButtonElement | null;
    if (!other) return;
    other.disabled = label !== null;
    other.style.opacity = button.style.opacity;
    other.style.cursor = button.style.cursor;
  });
}

/**
 * The accounts an upload on the current page syncs: all of them, unless the
 * active page mode narrows them (a single-account page). Returns null when the
 * page mode cannot find its account in the list.
 */
function selectPageAccounts(injectionPoint: InjectionPoint, accounts: AccountSummary[]): AccountSummary[] | null {
  const pageMode = getActivePageMode(injectionPoint);
  if (!pageMode?.selectAccounts) return accounts;
  const selected = pageMode.selectAccounts(accounts, window.location.hash || window.location.pathname);
  return selected.length > 0 ? selected : null;
}

const countSyncedAccounts = (integrationId: string): number =>
  accountService.getAccounts(integrationId).filter(({ syncEnabled }) => syncEnabled !== false).length;

/** Load the account list for an upload, telling the user, who sees no progress yet */
function loadAccountsForUpload({ api }: RegistryEntry): Promise<AccountSummary[]> {
  return withBusyOverlay('Loading accounts', () => api.getAccountsSummary());
}

/**
 * Decide what to do with accounts that are no longer listed as open, for
 * integrations with an `accountClosure` policy. The list is always loaded again:
 * an old one could make an open account look closed. A single-account page only
 * syncs what it shows.
 *
 * @returns The plan, or undefined when it does not apply
 */
async function planAccountClosures(registryEntry: RegistryEntry, state: UIState): Promise<ClosurePlan | undefined> {
  const { manifest, injectionPoint, api, syncHooks } = registryEntry;
  if (!manifest.accountClosure || getActivePageMode(injectionPoint)?.selectAccounts) return undefined;

  const listed = await loadAccountsForUpload(registryEntry);
  state.cachedAccounts = listed.filter((account) => !syncHooks.isAccountClosed?.(account));
  state.institutionConnected = true;
  const { describeMissingAccounts } = syncHooks;
  return planClosures({
    integrationId: manifest.id,
    displayName: manifest.displayName,
    accountKeyName: manifest.accountKeyName as string,
    policy: manifest.accountClosure,
    listed: state.cachedAccounts,
    describe:
      describeMissingAccounts &&
      (() =>
        withBusyOverlay('Checking for closed accounts', async () =>
          describeMissingAccounts(api as unknown as Parameters<DescribeMissingAccountsHook>[0], state.cachedAccounts),
        )),
  });
}

/** Say why an upload with no listed and no closing account does nothing. */
function reportNothingToSync({ id, displayName }: Manifest, { keptOpen }: ClosurePlan): void {
  if (keptOpen.length > 0) {
    toast.show(`No active ${displayName} accounts to sync.`, 'info');
  } else if (areAllAccountsClosed(id)) {
    toast.show(`All ${displayName} accounts are marked as closed. Nothing to sync.`, 'info');
  } else {
    throw new Error(`No ${displayName} accounts found.`);
  }
}

/** The upload buttons for the current page and connection state */
function buildUploadButton(registryEntry: RegistryEntry): HTMLElement {
  const {
    manifest: { id, displayName, uiExtensions },
    injectionPoint,
  } = registryEntry;
  const state = getUIState(id);
  const isSingleAccountPage = Boolean(getActivePageMode(injectionPoint)?.selectAccounts);
  return createUploadButton({
    isAuthenticated: state.institutionConnected,
    institutionName: displayName,
    buttonColor: resolveContainerStyle(injectionPoint).buttonColor,
    label: getUploadLabel(injectionPoint),
    busyLabel: state.uploadBusyLabel,
    minWidthPx: state.uploadButtonWidth,
    onUploadClick: handleAsync('Could not start the upload', () => handleUploadClick(registryEntry)),
    onUploadFromDateClick: uiExtensions?.uploadFromDate
      ? handleAsync('Could not start the upload', () => handleUploadFromDateClick(registryEntry))
      : undefined,
    accountGroups: isSingleAccountPage ? undefined : uiExtensions?.accountGroups,
    onGroupClick: handleAsync('Could not start the upload', (group: AccountGroup) =>
      handleUploadClick(registryEntry, { group }),
    ),
  });
}

/** The settings change the setup, so it has to be there first */
async function openSettings(): Promise<void> {
  if (await openSetupForSettings()) showSettingsModal();
}

/** Ask for a start date, then upload every account of the page from it. */
async function handleUploadFromDateClick(registryEntry: RegistryEntry): Promise<void> {
  const startDate = await showDatePickerPromise(
    formatDaysAgoLocal(30),
    'Upload balances and transactions again from this date. Transactions already uploaded are skipped.',
  );
  if (startDate) await handleUploadClick(registryEntry, { startDate });
}

/**
 * Handle the upload button click.
 * Maps every account first (or only the page's accounts on a single-account
 * page), then syncs them all under one progress dialog.
 */
async function handleUploadClick(
  registryEntry: RegistryEntry,
  { startDate, group }: { startDate?: string; group?: AccountGroup } = {},
): Promise<void> {
  const { manifest, api, syncHooks } = registryEntry;
  const { requireMonarchLogin, refreshAccountsOnUpload } = manifest.uiExtensions ?? {};
  const state = getUIState(manifest.id);
  const logPrefix = `[${manifest.displayName}]`;
  const startedAt = Date.now();

  // One upload at a time. The button can be rebuilt while this runs (status
  // refreshes, SPA navigation), so the guard lives in state, not on the button.
  if (state.uploadBusyLabel !== null) {
    debugLog(`${logPrefix} Upload already running, ignoring click`);
    return;
  }
  openSetupForSync();
  let dialog: { close: () => void } | undefined;

  try {
    if (refreshAccountsOnUpload) state.cachedAccounts = [];
    setUploadBusy(
      state,
      registryEntry.injectionPoint,
      state.cachedAccounts.length === 0 ? 'Fetching...' : 'Syncing...',
    );
    if (requireMonarchLogin && !(await ensureMonarchAuthentication(null, `sync ${manifest.displayName} accounts`))) {
      return;
    }

    const isWholeBank = !group && !getActivePageMode(registryEntry.injectionPoint)?.selectAccounts;
    dialog = openSyncDialog(`Syncing ${manifest.displayName}`, isWholeBank ? countSyncedAccounts(manifest.id) : 1);

    // Which accounts are closed is told from the setup
    if (isSetupMissing() && !(await openSetupBeforeSync())) return;

    const closures = await planAccountClosures(registryEntry, state);
    if (closures && state.cachedAccounts.length === 0 && closures.closing.length === 0) {
      reportNothingToSync(manifest, closures);
      return;
    }

    // No cached accounts yet (never fetched, or discovery is deferred to the
    // upload): fetch them now and let a real error (e.g. signed out) reach the user.
    if (state.cachedAccounts.length === 0 && !closures) {
      try {
        state.cachedAccounts = await loadAccountsForUpload(registryEntry);
        state.institutionConnected = true;
      } catch (error) {
        state.institutionConnected = false;
        debugLog(`${logPrefix} Account fetch failed:`, error);
        throw error;
      }
      if (state.cachedAccounts.length === 0) {
        throw new Error(`Could not retrieve ${manifest.displayName} accounts. Please refresh the page.`);
      }
    }

    // A single-account page may show an account opened since the list was
    // cached: refresh once before giving up.
    let accounts = selectPageAccounts(registryEntry.injectionPoint, state.cachedAccounts);
    if (!accounts) {
      state.cachedAccounts = await loadAccountsForUpload(registryEntry);
      accounts = selectPageAccounts(registryEntry.injectionPoint, state.cachedAccounts);
    }
    if (!accounts) {
      throw new Error(`Could not tell which ${manifest.displayName} account this page shows. Please refresh the page.`);
    }

    if (group) {
      accounts = accounts.filter(group.includes);
      if (accounts.length === 0) {
        toast.show(`No ${group.label} accounts found`, 'info');
        return;
      }
    }

    debugLog(`${logPrefix} Processing`, accounts.length, 'of', state.cachedAccounts.length, 'account(s)');

    setUploadBusy(state, registryEntry.injectionPoint, group ? `Syncing ${group.label}...` : 'Syncing...');
    const result = await syncAccountsTogether({
      integrationId: manifest.id,
      manifest,
      hooks: syncHooks,
      api,
      startDate,
      closures,
      accounts: accounts
        .filter((account) => account.accountId)
        .map((account) => ({
          account,
          accountDisplayName: account.displayName || `${manifest.displayName} Card (${account.endingIn})`,
        })),
    });
    debugLog(`${logPrefix} Upload finished:`, result);
    // No dialog opens when nothing is left to sync, so say why nothing happened
    if (result.skipped > 0 && result.success + result.failed + result.closed === 0 && !result.cancelled) {
      toast.show('Nothing to sync: sync is turned off in settings', 'info');
    }
  } catch (error) {
    debugLog(`${logPrefix} Upload error:`, error);
    toast.show((error as Error).message || 'Failed to start upload', 'error');
    // It stopped before any account was synced, which is all that happens while signed out of the bank
    shareSyncOutcome({
      institution: manifest.id,
      result: 'failed',
      problem: describeProblem(error, 'load_accounts'),
      seconds: Math.round((Date.now() - startedAt) / 1000),
      accounts: 0,
      transactions: 0,
    }).catch((shareError) => debugLog(`${logPrefix} Could not share how the sync went:`, shareError));
  } finally {
    dialog?.close();
    setUploadBusy(state, registryEntry.injectionPoint, null);
  }
}

// ──────────────────────────────────────────────────────────────
// UI Components Initialization
// ──────────────────────────────────────────────────────────────

/**
 * Initialize UI components inside the container.
 */
async function initializeUIComponents(container: HTMLElement, registryEntry: RegistryEntry): Promise<void> {
  const { manifest } = registryEntry;
  const state = getUIState(manifest.id);
  const logPrefix = `[${manifest.displayName}]`;
  const generation = ++state.initGeneration;

  try {
    // Clear existing dynamic content (keep header)
    Array.from(container.children)
      .slice(1)
      .forEach((child) => child.remove());

    // Connection status (show "Checking..." initially)
    const connectionStatus = createConnectionStatus(manifest.shortName ?? manifest.displayName);
    container.appendChild(connectionStatus);

    // With a cheap session check the button appears at once and the check runs
    // in the background; otherwise wait for the full probe first.
    const quickCheck = typeof registryEntry.api.checkConnection === 'function';
    if (quickCheck) {
      state.institutionConnected = true;
    } else {
      await probeConnection(registryEntry);
    }

    // Abort if a newer initialization started or the container was removed while probing
    if (generation !== state.initGeneration || !container.isConnected) {
      debugLog(`${logPrefix} Aborting stale UI initialization (gen ${generation} vs ${state.initGeneration})`);
      return;
    }

    // Defensive cleanup: remove any duplicate upload button container before inserting
    container
      .querySelectorAll('#generic-upload-button-container, .generic-upload-button-container')
      .forEach((el) => el.remove());

    // Upload button
    container.appendChild(buildUploadButton(registryEntry));

    if (quickCheck) {
      // Monarch's state is local, so show it now; the institution indicator
      // keeps saying "Checking..." until the background check answers.
      updateMonarchStatusOnly(connectionStatus);
      verifyConnectionInBackground(container, connectionStatus, registryEntry, generation);
    } else {
      // Update connection status indicators with probe results
      updateConnectionStatusDisplay(connectionStatus, registryEntry);
    }

    debugLog(
      `${logPrefix} UI components initialized, connected:`,
      state.institutionConnected,
      'accounts:',
      state.cachedAccounts.length,
    );
    toast.show(`${manifest.displayName} Balance Uploader initialized`, 'debug', 2000);
  } catch (error) {
    debugLog(`${logPrefix} Error initializing UI components:`, error);
    toast.show(`Failed to initialize ${manifest.displayName} Balance Uploader`, 'error');
  }
}

// ──────────────────────────────────────────────────────────────
// Status Updates
// ──────────────────────────────────────────────────────────────

/** Show the Monarch indicator (a local check) without touching the institution one. */
function updateMonarchStatusOnly(connectionStatus: HTMLElement): void {
  const monarchCredentials = authService.getMonarchCredentials();
  updateMonarchStatus(connectionStatus, Boolean(monarchCredentials), () => {
    const loginLink = createMonarchLoginLink('Login to Monarch', () => updateMonarchStatusOnly(connectionStatus));
    if (loginLink && (loginLink as HTMLAnchorElement).href) {
      window.open((loginLink as HTMLAnchorElement).href, '_blank');
    }
  });
}

/**
 * Run the session check after the button is already shown, then refresh the
 * indicators (and the button, if the session turned out to be signed out).
 */
function verifyConnectionInBackground(
  container: HTMLElement,
  connectionStatus: HTMLElement,
  registryEntry: RegistryEntry,
  generation: number,
): void {
  const state = getUIState(registryEntry.manifest.id);
  probeConnection(registryEntry)
    .then(() => {
      if (generation !== state.initGeneration || !container.isConnected) return;
      updateConnectionStatusDisplay(connectionStatus, registryEntry);
    })
    .catch((error) => {
      debugLog(`[${registryEntry.manifest.displayName}] Background connection check failed:`, error);
    });
}

/** Refresh the institution indicator, with the time its session has left when the integration shows it */
function updateInstitutionIndicator(connectionStatus: HTMLElement, { manifest, auth }: RegistryEntry): void {
  const connected = getUIState(manifest.id).institutionConnected;
  const expiry = manifest.uiExtensions?.showTokenExpiry
    ? createExpiryLabel(auth?.checkStatus?.(), connected)
    : undefined;
  updateInstitutionStatus(connectionStatus, manifest.shortName ?? manifest.displayName, connected, expiry);
}

/** Keep the countdown, and with it the Monarch indicator, up to date. Started once per integration. */
function startCountdown(registryEntry: RegistryEntry): void {
  const { manifest, injectionPoint } = registryEntry;
  const state = getUIState(manifest.id);
  if (state.countdownRunning || !manifest.uiExtensions?.showTokenExpiry) return;
  state.countdownRunning = true;
  setInterval(() => {
    const connectionStatus = getUIContainer(state, injectionPoint.containerId)?.querySelector<HTMLElement>(
      '#generic-connection-status',
    );
    if (!connectionStatus) return;
    updateInstitutionIndicator(connectionStatus, registryEntry);
    updateMonarchStatusOnly(connectionStatus);
  }, COUNTDOWN_INTERVAL_MS);
}

/**
 * Refresh all connection status indicators
 */
function updateConnectionStatusDisplay(connectionStatus: HTMLElement, registryEntry: RegistryEntry): void {
  if (!connectionStatus) return;

  const { manifest } = registryEntry;
  const state = getUIState(manifest.id);

  try {
    const monarchCredentials = authService.getMonarchCredentials();

    // Update institution indicator
    updateInstitutionIndicator(connectionStatus, registryEntry);

    // Update Monarch indicator with login link
    updateMonarchStatus(connectionStatus, Boolean(monarchCredentials), () => {
      const loginLink = createMonarchLoginLink('Login to Monarch', () => {
        updateConnectionStatusDisplay(connectionStatus, registryEntry);
      });
      if (loginLink && (loginLink as HTMLAnchorElement).href) {
        window.open((loginLink as HTMLAnchorElement).href, '_blank');
      }
    });

    // Refresh upload button with current connection state
    const existingUpload = getUIElement(state, 'generic-upload-button-container');
    if (existingUpload) {
      existingUpload.parentNode!.replaceChild(buildUploadButton(registryEntry), existingUpload);
    }

    debugLog(`[${manifest.displayName}] Connection status updated`);
  } catch (error) {
    debugLog(`[${manifest.displayName}] Error updating connection status:`, error);
  }
}

/**
 * Re-check the connection whenever the auth handler reports a change, e.g.
 * when credentials are captured from the page's requests after the UI was
 * shown. Attached once per integration; it acts on whichever container is in
 * the page at the time.
 */
function listenForAuthChanges(registryEntry: RegistryEntry): void {
  const { manifest, injectionPoint, auth } = registryEntry;
  const state = getUIState(manifest.id);
  if (state.authListenerAttached || typeof auth?.onStatusChange !== 'function') return;

  auth.onStatusChange(() => {
    const container = getUIContainer(state, injectionPoint.containerId);
    const connectionStatus = container?.querySelector('#generic-connection-status') as HTMLElement | null;
    if (!container || !connectionStatus) return;
    debugLog(`[${manifest.displayName}] Auth status changed, re-checking the connection`);
    verifyConnectionInBackground(container, connectionStatus, registryEntry, state.initGeneration);
  });
  state.authListenerAttached = true;
}

// ──────────────────────────────────────────────────────────────
// Async Element Waiting
// ──────────────────────────────────────────────────────────────

/**
 * Wait for injection target element using polling
 */
function waitForTargetElementAsync(injectionPoint: InjectionPoint, logPrefix: string): Promise<HTMLElement> {
  return new Promise((resolve, reject) => {
    const existing = findInjectionTarget(injectionPoint);
    if (existing) {
      resolve(existing.element);
      return;
    }

    let attempts = 0;
    const maxAttempts = 60; // 30 seconds at 500ms

    const checkInterval = setInterval(() => {
      attempts++;
      const element = findInjectionTarget(injectionPoint);

      if (element) {
        clearInterval(checkInterval);
        resolve(element.element);
      } else if (attempts >= maxAttempts) {
        clearInterval(checkInterval);
        reject(new Error(`${logPrefix} Injection target not found after 30s`));
      }
    }, 500);
  });
}

/**
 * Wait for target element using MutationObserver (for initial load)
 */
function waitForTargetElement(registryEntry: RegistryEntry): void {
  const { manifest, injectionPoint } = registryEntry;
  const state = getUIState(manifest.id);
  const logPrefix = `[${manifest.displayName}]`;

  if (state.cancelInitialObserver) {
    state.cancelInitialObserver();
  }

  let observer: MutationObserver | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let initialized = false;

  const stopObserver = (): void => {
    initialized = true;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    state.cancelInitialObserver = null;
  };

  state.cancelInitialObserver = stopObserver;

  observer = new MutationObserver(() => {
    const target = findInjectionTarget(injectionPoint);
    if (target && !initialized) {
      stopObserver();

      const container = createUIContainer(registryEntry);
      if (container) {
        initializeUIComponents(container, registryEntry).catch((error) =>
          debugLog(`[${registryEntry.manifest.displayName}] Could not show the uploader:`, error),
        );
        if (state.navigationManager) {
          state.navigationManager.uiInitialized = true;
        }
      }
    }
  });

  observer.observe(document.body, { childList: true, subtree: true });

  timeoutId = setTimeout(() => {
    if (!initialized) {
      debugLog(`${logPrefix} Timeout waiting for injection target (30s)`);
      stopObserver();
      toast.show(`${manifest.displayName} UI element not found`, 'warning');
    }
  }, 30000);

  debugLog(`${logPrefix} MutationObserver started, waiting for injection target...`);
}

// ──────────────────────────────────────────────────────────────
// Public API
// ──────────────────────────────────────────────────────────────

/**
 * Initialize the generic UI for a modular integration.
 *
 * This is the single entry point called by initializeModularIntegrationApp()
 * in src/index.js. It reads everything it needs from the registry entry.
 */
export async function initGenericUI(registryEntry: RegistryEntry): Promise<void> {
  const { manifest } = registryEntry;
  const state = getUIState(manifest.id);
  const logPrefix = `[${manifest.displayName}]`;

  try {
    debugLog(`${logPrefix} Initializing generic UI...`);

    // Create and start navigation manager if not already running
    if (!state.navigationManager) {
      state.navigationManager = new GenericNavigationManager(registryEntry);
    }
    if (!state.navigationManager.isInitialized) {
      state.navigationManager.startMonitoring();
    }
    listenForAuthChanges(registryEntry);
    startCountdown(registryEntry);

    // Try to create container immediately
    const container = createUIContainer(registryEntry);
    if (container) {
      await initializeUIComponents(container, registryEntry);
      state.navigationManager.uiInitialized = true;
    } else if (restoresUI(registryEntry.injectionPoint)) {
      debugLog(`${logPrefix} Injection target not found yet, the navigation monitor injects the UI once it renders`);
    } else {
      debugLog(`${logPrefix} Injection target not found yet, setting up MutationObserver...`);
      waitForTargetElement(registryEntry);
    }
  } catch (error) {
    debugLog(`${logPrefix} Error initializing UI:`, error);
    toast.show(`Failed to initialize ${manifest.displayName} Balance Uploader`, 'error');
  }
}
