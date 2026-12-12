/**
 * UI Manager
 * Responsible for initializing and managing UI components
 */

declare function GM_getValue(key: string, defaultValue?: unknown): unknown;

import { debugLog, isQuestradeAllAccountsPage, getLastUpdateDate } from '../../core/utils';
import authService from '../../services/auth';
import stateManager from '../../core/state';
import questradeApi from '../../api/questrade';
import toast from '../toast';
import uploadButton, { createTestingSection } from './components/uploadButton';
import { showSettingsModal } from '../components/settingsModal';
import { createMonarchLoginLink } from '../components/monarchLoginLink';
import { createVersionBadge } from '../components/versionBadge';
import { getAccountsForSync } from '../../services/questrade/balance';

interface StatusIndicators {
  questrade: HTMLDivElement;
  questradeExpiry: HTMLDivElement;
  monarch: HTMLDivElement;
  lastDownloaded: HTMLDivElement;
}

interface QuestradeToken {
  expires_at?: number;
  [key: string]: unknown;
}

type ContainerWithListener = HTMLDivElement & {
  accountListener?: (() => void) | null;
};

const QUESTRADE_FONT_FAMILY = '"Open Sans", QuestradeSans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const QUESTRADE_CONNECTED_COLOR = 'var(--ads-color-primary-500, #227c20)';

function createStatusIndicators(container: HTMLElement): StatusIndicators | null {
  if (!container) return null;
  const wrapper = document.createElement('div');
  wrapper.id = 'questrade-status-container';
  wrapper.className = 'balance-uploader-status';
  wrapper.style.cssText = 'display: flex; flex-direction: column; gap: 6px; margin: 12px 0 16px; padding: 12px 14px; border-radius: 8px; background-color: var(--mu-bg-secondary, #f7f9fb); border: 1px solid var(--mu-border-light, #e6ebf1); font-size: 13px; line-height: 18px;';
  const questradeStatus = document.createElement('div');
  questradeStatus.className = 'questrade-status-indicator';
  questradeStatus.textContent = 'Questrade: Checking...';
  questradeStatus.style.cssText = 'display: flex; align-items: center; gap: 6px; font-weight: 600;';
  wrapper.appendChild(questradeStatus);
  const questradeExpiry = document.createElement('div');
  questradeExpiry.className = 'questrade-expiry-indicator';
  questradeExpiry.style.cssText = 'display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--mu-text-secondary, #5e6d83);';
  wrapper.appendChild(questradeExpiry);
  const monarchStatus = document.createElement('div');
  monarchStatus.className = 'monarch-status-indicator';
  monarchStatus.textContent = 'Monarch: Checking...';
  monarchStatus.style.cssText = 'display: flex; align-items: center; gap: 6px; font-weight: 600;';
  wrapper.appendChild(monarchStatus);
  const lastDownloaded = document.createElement('div');
  lastDownloaded.className = 'last-downloaded-note';
  lastDownloaded.style.cssText = 'display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--mu-text-secondary, #5e6d83);';
  wrapper.appendChild(lastDownloaded);
  container.appendChild(wrapper);
  return { questrade: questradeStatus, questradeExpiry, monarch: monarchStatus, lastDownloaded };
}

export function updateStatusIndicators(indicators: StatusIndicators | null): void {
  if (!indicators) return;
  const state = stateManager.getState();
  if (indicators.questrade) {
    const questradeToken = questradeApi.getToken() as QuestradeToken | null;
    if (questradeToken) {
      indicators.questrade.textContent = 'Questrade: Connected';
      indicators.questrade.style.color = QUESTRADE_CONNECTED_COLOR;
    } else {
      indicators.questrade.textContent = 'Questrade: Not connected';
      indicators.questrade.style.color = '#dc3545';
    }
  }
  if (indicators.questradeExpiry) {
    const questradeToken = questradeApi.getToken() as QuestradeToken | null;
    if (questradeToken && questradeToken.expires_at) {
      const expiryTime = new Date(questradeToken.expires_at * 1000);
      const now = new Date();
      const minutesLeft = Math.floor((expiryTime.getTime() - now.getTime()) / 60000);
      if (minutesLeft > 0) {
        indicators.questradeExpiry.textContent = `Token expires in ${minutesLeft} minutes`;
        if (minutesLeft < 5) {
          indicators.questradeExpiry.style.color = '#dc3545';
        } else if (minutesLeft < 15) {
          indicators.questradeExpiry.style.color = '#fd7e14';
        } else {
          indicators.questradeExpiry.style.color = '#666';
        }
      } else {
        indicators.questradeExpiry.textContent = 'Token expired';
        indicators.questradeExpiry.style.color = '#dc3545';
      }
    } else {
      indicators.questradeExpiry.textContent = '';
    }
  }
  if (indicators.monarch) {
    const monarchCredentials = authService.getMonarchCredentials();
    indicators.monarch.innerHTML = '';
    if (monarchCredentials) {
      indicators.monarch.textContent = 'Monarch: Connected';
      indicators.monarch.style.color = QUESTRADE_CONNECTED_COLOR;
    } else {
      const loginLink = createMonarchLoginLink('Monarch: Connect', () => {
        updateStatusIndicators(indicators);
      });
      indicators.monarch.appendChild(loginLink);
    }
  }
  if (indicators.lastDownloaded && state.currentAccount.id) {
    const lastUsedDate = getLastUpdateDate(state.currentAccount.id, 'questrade');
    if (lastUsedDate) {
      indicators.lastDownloaded.textContent = `Last download: ${lastUsedDate}`;
    } else {
      indicators.lastDownloaded.textContent = 'No previous download found';
    }
  } else if (indicators.lastDownloaded) {
    indicators.lastDownloaded.textContent = '';
  }
}

function createHeaderWithGearButton(container: HTMLDivElement): void {
  const header = document.createElement('div');
  header.id = 'questrade-uploader-header';
  header.style.cssText = 'display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; margin-bottom: 4px;';
  const titleSection = document.createElement('div');
  titleSection.style.cssText = 'display: flex; flex-direction: column; min-width: 0;';
  const titleRow = document.createElement('div');
  titleRow.style.cssText = 'display: flex; align-items: center; gap: 8px; flex-wrap: wrap;';
  const title = document.createElement('h3');
  title.id = 'questrade-uploader-title';
  title.textContent = 'Balance History Uploader';
  title.style.cssText = `margin: 0; font-family: ${QUESTRADE_FONT_FAMILY}; font-size: 16px; font-weight: 700; line-height: 24px; color: var(--mu-text-primary, #262d33);`;
  titleRow.appendChild(title);
  titleRow.appendChild(createVersionBadge('questrade'));
  titleSection.appendChild(titleRow);
  const subtitle = document.createElement('div');
  subtitle.textContent = 'Questrade → Monarch Money';
  subtitle.style.cssText = 'font-size: 12px; line-height: 18px; color: var(--mu-text-secondary, #5e6d83); margin-top: 2px;';
  titleSection.appendChild(subtitle);
  const settingsButton = document.createElement('button');
  settingsButton.id = 'questrade-settings-button';
  settingsButton.innerHTML = '⚙️';
  settingsButton.title = 'Settings';
  settingsButton.style.cssText = 'background: none; border: none; font-size: 16px; cursor: pointer; padding: 4px 8px; border-radius: 1000px; color: var(--mu-text-secondary, #5e6d83); transition: background-color 0.2s; flex-shrink: 0;';
  settingsButton.addEventListener('click', showSettingsModal);
  settingsButton.addEventListener('mouseover', () => { settingsButton.style.backgroundColor = 'var(--mu-hover-bg, #f0f3f7)'; });
  settingsButton.addEventListener('mouseout', () => { settingsButton.style.backgroundColor = 'transparent'; });
  header.appendChild(titleSection);
  header.appendChild(settingsButton);
  container.appendChild(header);
}

function createButtonContainer(): HTMLDivElement {
  const container = document.createElement('div');
  container.id = 'balance-uploader-container';
  container.style.cssText = `position: relative; margin: 0 0 16px 0; padding: 16px 20px; background-color: var(--mu-bg-primary, #ffffff); color: var(--mu-text-primary, #262d33); border: 1px solid var(--mu-border, #ced6e2); border-radius: 12px; box-shadow: none; font-family: ${QUESTRADE_FONT_FAMILY}; box-sizing: border-box;`;
  createHeaderWithGearButton(container);
  return container;
}

const HOME_SIDEBAR_DESKTOP_SELECTOR = 'app-content-cards-container[placement="home_sidebar"].d-lg-block';
const HOME_SIDEBAR_FALLBACK_SELECTOR =
  'app-content-cards-container[placement="home_sidebar"], .content-cards-container[data-placement="home_sidebar"]';
const ACCOUNT_SIDEBAR_SELECTOR = 'app-general-account-sidebar';
const RIGHT_COLUMN_FALLBACK_SELECTOR = 'div.col-12.col-lg-4';

let sidebarObserver: MutationObserver | null = null;

/**
 * Recursively queries the DOM including open Shadow DOM roots.
 */
function querySelectorDeep(selector: string, root: ParentNode = document): Element | null {
  const direct = root.querySelector(selector);
  if (direct) return direct;
  const elements = root.querySelectorAll('*');
  for (let i = 0; i < elements.length; i += 1) {
    const { shadowRoot } = elements[i];
    if (shadowRoot) {
      const found = querySelectorDeep(selector, shadowRoot);
      if (found) return found;
    }
  }
  return null;
}

function waitForTargetElementDeep(finder: () => Element | null, timeout = 30000): Promise<Element | null> {
  return new Promise((resolve) => {
    const existing = finder();
    if (existing) {
      resolve(existing);
      return;
    }
    const pollIntervalMs = 200;
    const deadline = Date.now() + timeout;
    const intervalId = setInterval(() => {
      const found = finder();
      if (found) {
        clearInterval(intervalId);
        resolve(found);
      } else if (Date.now() >= deadline) {
        clearInterval(intervalId);
        debugLog(`Timeout waiting for Questrade sidebar insertion point (${timeout}ms)`);
        resolve(null);
      }
    }, pollIntervalMs);
  });
}

function observeSidebarContainer(
  container: HTMLElement,
  isStillActivePage: () => boolean,
  reattach: () => void,
): void {
  if (sidebarObserver) {
    sidebarObserver.disconnect();
    sidebarObserver = null;
  }
  const root = container.getRootNode();
  sidebarObserver = new MutationObserver(() => {
    if (!isStillActivePage()) {
      sidebarObserver?.disconnect();
      sidebarObserver = null;
      return;
    }
    if (!container.isConnected) {
      reattach();
    }
  });
  sidebarObserver.observe(root, { childList: true, subtree: true });
}

function findHomeSidebarCardsTarget(): Element | null {
  return querySelectorDeep(HOME_SIDEBAR_DESKTOP_SELECTOR)
    || querySelectorDeep(HOME_SIDEBAR_FALLBACK_SELECTOR);
}

function attachBeforeHomeSidebarTarget(container: HTMLElement, targetElement: Element): void {
  // Insert before the host <app-content-cards-container> when present, because Questrade
  // sets inline style="display: none;" on it when empty, which would hide children inside it.
  const insertionTarget = targetElement.closest('app-content-cards-container') || targetElement;
  insertionTarget.before(container);
}

function isPlacedBeforeHomeSidebar(container: HTMLElement): boolean {
  const target = findHomeSidebarCardsTarget();
  if (!target) return false;
  const insertionTarget = target.closest('app-content-cards-container') || target;
  return insertionTarget.previousElementSibling === container;
}

async function injectBeforeHomeSidebarCards(container: HTMLElement): Promise<boolean> {
  const targetElement = await waitForTargetElementDeep(findHomeSidebarCardsTarget, 30000);
  if (!targetElement) {
    debugLog('Could not find home_sidebar content-cards-container insertion point after waiting');
    toast.show('UI element not found - please refresh the page', 'warning');
    return false;
  }
  debugLog('Adding button container before home_sidebar content-cards-container');
  attachBeforeHomeSidebarTarget(container, targetElement);
  observeSidebarContainer(container, isQuestradeAllAccountsPage, () => {
    const target = findHomeSidebarCardsTarget();
    if (target) {
      debugLog('Re-attaching button container after Questrade view re-render');
      attachBeforeHomeSidebarTarget(container, target);
    }
  });
  return true;
}

function findAccountSidebarTarget(): Element | null {
  return querySelectorDeep(ACCOUNT_SIDEBAR_SELECTOR)
    || querySelectorDeep(RIGHT_COLUMN_FALLBACK_SELECTOR);
}

function attachInAccountSidebar(container: HTMLElement, targetElement: Element): void {
  if (targetElement.matches(ACCOUNT_SIDEBAR_SELECTOR)) {
    targetElement.before(container);
  } else {
    targetElement.prepend(container);
  }
}

function isPlacedInAccountSidebar(container: HTMLElement): boolean {
  const target = findAccountSidebarTarget();
  if (!target) return false;
  return target.matches(ACCOUNT_SIDEBAR_SELECTOR)
    ? target.previousElementSibling === container
    : target.firstElementChild === container;
}

async function injectInAccountSidebar(container: HTMLElement): Promise<boolean> {
  const targetElement = await waitForTargetElementDeep(findAccountSidebarTarget, 30000);
  if (!targetElement) {
    debugLog('Could not find account right-sidebar insertion point after waiting');
    toast.show('UI element not found - please refresh the page', 'warning');
    return false;
  }
  debugLog('Adding button container to single-account right sidebar');
  attachInAccountSidebar(container, targetElement);
  observeSidebarContainer(container, () => /\/accounts\/[^/]+/.test(window.location.pathname), () => {
    const target = findAccountSidebarTarget();
    if (target) {
      debugLog('Re-attaching single-account container after Questrade view re-render');
      attachInAccountSidebar(container, target);
    }
  });
  return true;
}

export async function initSingleAccountUI(): Promise<void> {
  try {
    const matches = window.location.pathname.match(/\/accounts\/([^/]+)/);
    const accountId = matches?.[1] || null;
    if (!accountId) {
      debugLog('No account ID found in URL, skipping single account UI');
      return;
    }
    let container = querySelectorDeep('#balance-uploader-container') as ContainerWithListener | null;
    let isNewContainer = false;
    if (!container) {
      container = createButtonContainer() as ContainerWithListener;
      isNewContainer = true;
    }
    if (isNewContainer || !isPlacedInAccountSidebar(container)) {
      const injected = await injectInAccountSidebar(container);
      if (!injected) return;
    }
    if (!isNewContainer) {
      container.innerHTML = '';
      createHeaderWithGearButton(container);
      if (container.accountListener) {
        container.accountListener();
        container.accountListener = null;
      }
    }
    const indicators = createStatusIndicators(container);
    stateManager.setUiElement('questrade', indicators!.questrade);
    stateManager.setUiElement('questradeExpiry', indicators!.questradeExpiry);
    stateManager.setUiElement('monarch', indicators!.monarch);
    stateManager.setUiElement('lastDownloadedNote', indicators!.lastDownloaded);
    updateStatusIndicators(indicators);
    const currentState = stateManager.getState();
    const accountName = currentState.currentAccount.nickname && currentState.currentAccount.nickname !== 'unknown'
      ? currentState.currentAccount.nickname : 'Loading...';
    const uploadBtn = uploadButton.createSingleAccountUploadButton(accountId, accountName);
    uploadBtn.id = 'single-account-upload-btn';
    container.appendChild(uploadBtn);
    if (container.accountListener) {
      container.accountListener();
      container.accountListener = null;
    }
    const targetContainer = container;
    container.accountListener = stateManager.addListener('account', (newState: ReturnType<typeof stateManager.getState>) => {
      const existingBtn = targetContainer.querySelector<HTMLButtonElement>('#single-account-upload-btn');
      if (existingBtn && newState.currentAccount.id && newState.currentAccount.nickname !== 'unknown') {
        uploadButton.setSyncButtonIdleLabel(existingBtn, `Upload ${newState.currentAccount.nickname} to Monarch`);
        debugLog(`Updated upload button text to: ${newState.currentAccount.nickname}`);
      }
      updateStatusIndicators(indicators);
    });
    const testingSection = createTestingSection({ accountId, accountName });
    if (testingSection) {
      container.appendChild(testingSection);
    }
    debugLog(`Single account UI initialized for account: ${accountId}`);
  } catch (error) {
    debugLog('Error initializing single account UI:', error, 'error');
  }
}

export async function initAllAccountsUI(): Promise<void> {
  try {
    if (!isQuestradeAllAccountsPage()) return;
    let container = querySelectorDeep('#balance-uploader-container') as ContainerWithListener | null;
    let isNewContainer = false;
    if (!container) {
      container = createButtonContainer() as ContainerWithListener;
      isNewContainer = true;
    }
    if (isNewContainer || !isPlacedBeforeHomeSidebar(container)) {
      const injected = await injectBeforeHomeSidebarCards(container);
      if (!injected) return;
    }
    let accounts: unknown[] = [];
    const maxRetries = 10;
    const retryDelay = 1000;
    debugLog('Starting to fetch accounts with retries (using getAccountsForSync)...');
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        accounts = await getAccountsForSync({ includeClosed: false }) as unknown[];
        if (accounts && accounts.length > 0) {
          debugLog(`Successfully fetched ${accounts.length} accounts on attempt ${attempt} (merged API + storage)`);
          break;
        }
        if (attempt < maxRetries) {
          debugLog(`No accounts found on attempt ${attempt}, retrying in ${retryDelay}ms...`);
          await new Promise((resolve) => setTimeout(resolve, retryDelay));
        }
      } catch (error) {
        debugLog(`Error fetching accounts on attempt ${attempt}:`, error);
        if (attempt < maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, retryDelay));
        }
      }
    }
    if (!accounts || accounts.length === 0) {
      debugLog('No accounts found after all retry attempts');
      toast.show('No accounts found after waiting for data to load', 'debug');
      return;
    }
    if (!isNewContainer) {
      container.innerHTML = '';
      createHeaderWithGearButton(container);
      debugLog('Cleared existing content from container, recreated header with gear button');
    }
    const indicators = createStatusIndicators(container);
    stateManager.setUiElement('questrade', indicators!.questrade);
    stateManager.setUiElement('questradeExpiry', indicators!.questradeExpiry);
    stateManager.setUiElement('monarch', indicators!.monarch);
    updateStatusIndicators(indicators);
    const bulkBtn = uploadButton.createBulkUploadButton(accounts);
    container.appendChild(bulkBtn);
    const testingSection = createTestingSection();
    if (testingSection) {
      container.appendChild(testingSection);
    }
    debugLog('All accounts UI initialized');
  } catch (error) {
    debugLog('Error initializing all accounts UI:', error, 'error');
  }
}

export async function initUI(): Promise<void> {
  try {
    const url = window.location.href;
    if (isQuestradeAllAccountsPage()) {
      await initAllAccountsUI();
    } else if (url.includes('/accounts/')) {
      await initSingleAccountUI();
    } else {
      debugLog('Not on a supported Questrade page');
    }
  } catch (error) {
    debugLog('Error initializing UI:', error, 'error');
  }
}

function refreshQuestradeUI(): boolean {
  try {
    const container = querySelectorDeep('#balance-uploader-container');
    if (!container) {
      debugLog('Questrade container not found, cannot refresh');
      return false;
    }
    const existingTestingSection = container.querySelector('#questrade-testing-section');
    if (existingTestingSection) {
      existingTestingSection.remove();
    }
    const testingSection = createTestingSection();
    if (testingSection) {
      container.appendChild(testingSection);
    }
    debugLog('Questrade UI refreshed');
    return true;
  } catch (error) {
    debugLog('Error refreshing Questrade UI:', error);
    return false;
  }
}

export default {
  initUI,
  createButtonContainer,
  updateStatusIndicators,
  refreshQuestradeUI,
};