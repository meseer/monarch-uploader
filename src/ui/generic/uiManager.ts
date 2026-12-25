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
import toast from '../toast';
import { showSettingsModal } from '../components/settingsModal';
import { createConnectionStatus, updateInstitutionStatus, updateMonarchStatus } from './components/connectionStatus';
import { createUploadButton, UPLOAD_BUTTON_LABEL } from './components/uploadButton';
import { createMonarchLoginLink } from '../components/monarchLoginLink';
import { createVersionBadge } from '../components/versionBadge';
import { syncAccountsTogether } from '../../services/common/multiAccountSync';
import authService from '../../services/auth';
import { insertElement } from './injection';
import { queryAllDeep } from './shadowDom';
import { areAllAccountsClosed, planClosures, type ClosurePlan } from '../../services/common/accountClosure';
import { showDatePickerPromise } from '../components/datePicker';
import type {
  AccountClosurePolicy, DescribeMissingAccountsHook, IsAccountClosedHook, InjectionContainerStyle, InjectionInsertMethod, IntegrationUIExtensions,
} from '../../integrations/types';

// ──────────────────────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────────────────────

interface PageMode {
  id: string;
  urlPattern: RegExp;
  selectors?: SelectorEntry[];
  containerStyle?: InjectionContainerStyle;
  layout?: 'stacked' | 'bar' | 'compact' | 'inline';
  selectAccounts?: (accounts: AccountSummary[], url: string) => AccountSummary[];
}

interface SelectorEntry {
  selector: string;
  insertMethod: InjectionInsertMethod;
}

interface InjectionTarget {
  element: HTMLElement;
  insertMethod: InjectionInsertMethod;
}

interface InjectionPoint {
  containerId: string;
  selectors: SelectorEntry[];
  pageModes?: PageMode[];
  skipPatterns?: RegExp[];
  containerStyle?: InjectionContainerStyle;
  customCss?: string;
  shadowDom?: boolean;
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
  auth?: { onStatusChange?: (listener: () => void) => () => void } | null;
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
  /** The injected container; `document.getElementById` cannot reach it inside a shadow root */
  container: HTMLElement | null;
}

// ──────────────────────────────────────────────────────────────
// Per-integration UI state
// ──────────────────────────────────────────────────────────────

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
      container: null,
    });
  }
  return uiStateMap.get(integrationId) as UIState;
}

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
    window.addEventListener('hashchange', () => this.handleNavigation());

    // Listen for popstate (React/Vue SPAs)
    window.addEventListener('popstate', () => this.handleNavigation());

    // Poll for URL changes (catches programmatic navigation)
    this.pollInterval = setInterval(() => {
      const newUrl = window.location.href;
      if (newUrl !== this.currentUrl) {
        this.currentUrl = newUrl;
        this.handleNavigation();
      } else if (this.injectionPoint.shadowDom) {
        this.restoreMissingUI();
      }
    }, 500);

    this.isInitialized = true;
  }

  /** Inject the UI when its target is in the page but the UI is not (first render, or a re-render) */
  restoreMissingUI(): void {
    if (this.reinitializingPromise || this.hasUIContainer() || !this.shouldShowUI()) return;
    if (!findInjectionTarget(this.injectionPoint)) return;
    debugLog(`${this.logPrefix} UI missing from the page, injecting it`);
    this.reinitializeUI();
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
    if (this.reinitializingPromise) {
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
 * Check if an element is visible in the DOM
 */
/**
 * Container style for the active page: the global style with the page mode's
 * overrides on top.
 */
function resolveContainerStyle(injectionPoint: InjectionPoint): InjectionContainerStyle {
  return { ...injectionPoint.containerStyle, ...getActivePageMode(injectionPoint)?.containerStyle };
}

/**
 * Add a stylesheet once, where it reaches `target`: in <head>, or in the shadow
 * root that holds it (page styles do not reach into shadow roots).
 */
function addStylesheet(styleId: string, css: string, target: HTMLElement): void {
  const targetRoot = target.getRootNode();
  const parent = targetRoot instanceof ShadowRoot ? targetRoot : document.head;
  if (parent.querySelector(`#${styleId}`)) return;
  const style = document.createElement('style');
  style.id = styleId;
  style.textContent = css;
  parent.appendChild(style);
}

/**
 * Add the stylesheet for the `bar`, `compact` and `inline` layouts. It is a
 * stylesheet, not inline styles, because the container's children are rebuilt
 * on every initialization. All layouts hide the "X → Monarch Money" subtitle
 * (the status line already names the institution) to keep the element short.
 */
function ensureLayoutStyles(
  containerId: string, integrationId: string, layout: 'bar' | 'compact' | 'inline', target: HTMLElement,
): void {
  const root = `#${containerId}`;
  const status = `${root} > #generic-connection-status`;
  const shared = `
    ${root}[data-layout] { display: grid; align-items: center; }
    ${root}[data-layout] > * { margin: 0 !important; }
    ${root}[data-layout] > #${integrationId}-ui-header { grid-area: head; }
    ${root}[data-layout] #${integrationId}-uploader-subtitle { display: none; }
    ${root}[data-layout] > #generic-upload-button-container { grid-area: btn; }
    ${root}[data-layout] #generic-upload-button { margin: 0 !important; }
    ${status} {
      grid-area: stat; border: none !important; padding: 0 !important;
      background: none !important; font-size: 12px !important; min-width: 0;
    }
    ${status} > * { margin: 0 !important; padding: 0 !important; font-size: 12px !important; }
  `;

  const barCss = `
    ${root}[data-layout="bar"] {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas: "head btn" "stat btn";
      gap: 4px 20px;
    }
    ${root}[data-layout="bar"] > #generic-connection-status {
      flex-direction: column !important; flex-wrap: nowrap; gap: 2px !important;
    }
    @media (max-width: 520px) {
      ${root}[data-layout="bar"] {
        grid-template-columns: minmax(0, 1fr);
        grid-template-areas: "head" "stat" "btn";
      }
    }
  `;

  const compactCss = `
    ${root}[data-layout="compact"] {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas: "head head" "stat btn";
      gap: 8px 12px;
    }
    ${root}[data-layout="compact"] > #generic-connection-status {
      flex-direction: column !important; flex-wrap: nowrap; gap: 2px !important;
    }
    ${root}[data-layout="compact"] #generic-upload-button { padding: 9px 14px !important; font-size: 13px !important; }
  `;

  // One row sized to its content, for a page's own toolbar or flex row. The
  // version badge goes too, and long status text is cut rather than wrapped.
  const inlineCss = `
    ${root}[data-layout="inline"] {
      width: auto !important; flex: 0 1 auto; min-width: 0; align-self: center;
      grid-template-columns: auto minmax(0, auto) auto;
      grid-template-areas: "head stat btn";
      gap: 0 10px; white-space: nowrap;
    }
    ${root}[data-layout="inline"] #${integrationId}-ui-header [id$="-version-badge"] { display: none !important; }
    ${root}[data-layout="inline"] #${integrationId}-uploader-title { font-size: 14px !important; }
    ${root}[data-layout="inline"] #${integrationId}-ui-header > div > div { gap: 4px !important; }
    ${root}[data-layout="inline"] #${integrationId}-settings-button { padding: 2px 4px !important; font-size: 12px !important; }
    ${root}[data-layout="inline"] > #generic-connection-status {
      flex-direction: column !important; flex-wrap: nowrap; gap: 0 !important; overflow: hidden;
    }
    ${root}[data-layout="inline"] > #generic-connection-status > * {
      font-size: 11px !important; line-height: 14px; overflow: hidden; text-overflow: ellipsis;
    }
    ${root}[data-layout="inline"] #generic-upload-button { padding: 7px 10px !important; font-size: 13px !important; }
  `;

  const layoutCss = { bar: barCss, compact: compactCss, inline: inlineCss };
  addStylesheet(`${containerId}-layout-style`, shared + layoutCss[layout], target);
}

function isElementVisible(el: HTMLElement): boolean {
  return el.offsetParent !== null || el.offsetWidth > 0 || el.offsetHeight > 0;
}

/**
 * Find the injection target element using per-page-mode selectors.
 * Falls back to global selectors if no page mode matches.
 */
function findInjectionTarget(injectionPoint: InjectionPoint): InjectionTarget | null {
  const pageMode = getActivePageMode(injectionPoint);
  const selectors = pageMode?.selectors?.length ? pageMode.selectors : injectionPoint.selectors;

  for (const { selector, insertMethod } of selectors) {
    const elements = injectionPoint.shadowDom ? queryAllDeep(selector) : document.querySelectorAll(selector);
    if (elements.length === 0) continue;

    // Prefer the first visible element
    for (const el of elements) {
      if (isElementVisible(el as HTMLElement)) {
        return { element: el as HTMLElement, insertMethod };
      }
    }

    // Fallback: return first match even if visibility check fails
    return { element: elements[0] as HTMLElement, insertMethod };
  }
  return null;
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
  settingsButton.addEventListener('click', showSettingsModal);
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

/**
 * Put the upload button into (or out of) its busy state. Updates the state and
 * whichever button is in the page right now, so it also works after the button
 * was rebuilt.
 */
function setUploadBusy(state: UIState, label: string | null): void {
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
  button.textContent = label ?? UPLOAD_BUTTON_LABEL;
  button.style.minWidth = label !== null && state.uploadButtonWidth ? `${state.uploadButtonWidth}px` : '';
  button.style.opacity = label !== null ? '0.6' : '';
  button.style.cursor = label !== null ? 'not-allowed' : 'pointer';

  const fromDateButton = getUIElement(state, 'generic-upload-from-date-button') as HTMLButtonElement | null;
  if (fromDateButton) {
    fromDateButton.disabled = label !== null;
    fromDateButton.style.opacity = button.style.opacity;
    fromDateButton.style.cursor = button.style.cursor;
  }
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

/**
 * Decide what to do with accounts that are no longer listed as open, for
 * integrations with an `accountClosure` policy. The list is always loaded again:
 * an old one could make an open account look closed. A single-account page only
 * syncs what it shows.
 *
 * @returns The plan, or undefined when it does not apply
 */
async function planAccountClosures(
  { manifest, injectionPoint, api, syncHooks }: RegistryEntry, state: UIState,
): Promise<ClosurePlan | undefined> {
  if (!manifest.accountClosure || getActivePageMode(injectionPoint)?.selectAccounts) return undefined;

  const listed = await api.getAccountsSummary();
  state.cachedAccounts = listed.filter((account) => !syncHooks.isAccountClosed?.(account));
  state.institutionConnected = true;
  const { describeMissingAccounts } = syncHooks;
  return planClosures({
    integrationId: manifest.id,
    displayName: manifest.displayName,
    accountKeyName: manifest.accountKeyName as string,
    policy: manifest.accountClosure,
    listed: state.cachedAccounts,
    describe: describeMissingAccounts && (() => describeMissingAccounts(
      api as unknown as Parameters<DescribeMissingAccountsHook>[0], state.cachedAccounts,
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

/** Click handlers of the upload buttons */
function uploadHandlers(registryEntry: RegistryEntry) {
  return {
    onUploadClick: (button: HTMLButtonElement) => { handleUploadClick(button, registryEntry); },
    onUploadFromDateClick: registryEntry.manifest.uiExtensions?.uploadFromDate
      ? () => { handleUploadFromDateClick(registryEntry); }
      : undefined,
  };
}

/** Ask for a start date, then upload every account of the page from it. */
async function handleUploadFromDateClick(registryEntry: RegistryEntry): Promise<void> {
  const startDate = await showDatePickerPromise(
    formatDaysAgoLocal(30),
    'Upload balances and transactions again from this date. Transactions already uploaded are skipped.',
  );
  if (startDate) await handleUploadClick(null, registryEntry, startDate);
}

/**
 * Handle the upload button click.
 * Maps every account first (or only the page's accounts on a single-account
 * page), then syncs them all under one progress dialog.
 */
async function handleUploadClick(
  _button: HTMLButtonElement | null, registryEntry: RegistryEntry, startDate?: string,
): Promise<void> {
  const { manifest, api, syncHooks } = registryEntry;
  const state = getUIState(manifest.id);
  const logPrefix = `[${manifest.displayName}]`;

  // One upload at a time. The button can be rebuilt while this runs (status
  // refreshes, SPA navigation), so the guard lives in state, not on the button.
  if (state.uploadBusyLabel !== null) {
    debugLog(`${logPrefix} Upload already running, ignoring click`);
    return;
  }

  try {
    setUploadBusy(state, state.cachedAccounts.length === 0 ? 'Fetching...' : 'Syncing...');

    const closures = await planAccountClosures(registryEntry, state);
    if (closures && state.cachedAccounts.length === 0 && closures.closing.length === 0) {
      reportNothingToSync(manifest, closures);
      return;
    }

    // No cached accounts yet (never fetched, or discovery is deferred to the
    // upload): fetch them now and let a real error (e.g. signed out) reach the user.
    if (state.cachedAccounts.length === 0 && !closures) {
      try {
        state.cachedAccounts = await api.getAccountsSummary();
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
      state.cachedAccounts = await api.getAccountsSummary();
      accounts = selectPageAccounts(registryEntry.injectionPoint, state.cachedAccounts);
    }
    if (!accounts) {
      throw new Error(`Could not tell which ${manifest.displayName} account this page shows. Please refresh the page.`);
    }

    debugLog(`${logPrefix} Processing`, accounts.length, 'of', state.cachedAccounts.length, 'account(s)');

    setUploadBusy(state, 'Syncing...');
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
  } finally {
    setUploadBusy(state, null);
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
    Array.from(container.children).slice(1).forEach((child) => child.remove());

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
    container.querySelectorAll('#generic-upload-button-container, .generic-upload-button-container')
      .forEach((el) => el.remove());

    // Upload button
    const uploadButton = createUploadButton({
      isAuthenticated: state.institutionConnected,
      institutionName: manifest.displayName,
      buttonColor: resolveContainerStyle(registryEntry.injectionPoint).buttonColor,
      busyLabel: state.uploadBusyLabel,
      minWidthPx: state.uploadButtonWidth,
      ...uploadHandlers(registryEntry),
    });
    container.appendChild(uploadButton);

    if (quickCheck) {
      // Monarch's state is local, so show it now; the institution indicator
      // keeps saying "Checking..." until the background check answers.
      updateMonarchStatusOnly(connectionStatus);
      verifyConnectionInBackground(container, connectionStatus, registryEntry, generation);
    } else {
      // Update connection status indicators with probe results
      updateConnectionStatusDisplay(connectionStatus, registryEntry);
    }

    debugLog(`${logPrefix} UI components initialized, connected:`, state.institutionConnected,
      'accounts:', state.cachedAccounts.length);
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
  probeConnection(registryEntry).then(() => {
    if (generation !== state.initGeneration || !container.isConnected) return;
    updateConnectionStatusDisplay(connectionStatus, registryEntry);
  }).catch((error) => {
    debugLog(`[${registryEntry.manifest.displayName}] Background connection check failed:`, error);
  });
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
    updateInstitutionStatus(connectionStatus, manifest.shortName ?? manifest.displayName, state.institutionConnected);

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
      const newUploadButton = createUploadButton({
        isAuthenticated: state.institutionConnected,
        institutionName: manifest.displayName,
        buttonColor: resolveContainerStyle(registryEntry.injectionPoint).buttonColor,
        busyLabel: state.uploadBusyLabel,
        minWidthPx: state.uploadButtonWidth,
        ...uploadHandlers(registryEntry),
      });
      existingUpload.parentNode!.replaceChild(newUploadButton, existingUpload);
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
        initializeUIComponents(container, registryEntry);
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

    // Try to create container immediately
    const container = createUIContainer(registryEntry);
    if (container) {
      await initializeUIComponents(container, registryEntry);
      state.navigationManager.uiInitialized = true;
    } else if (registryEntry.injectionPoint.shadowDom) {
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
