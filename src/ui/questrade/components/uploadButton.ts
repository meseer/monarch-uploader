/**
 * Upload Button Component
 * Creates buttons for uploading balance history
 */

declare function GM_getValue(key: string, defaultValue?: unknown): unknown;

import { debugLog, calculateFromDateWithLookback, getTodayLocal, formatDate } from '../../../core/utils';
import { STORAGE } from '../../../core/config';
import stateManager from '../../../core/state';
import toast from '../../toast';
import { ensureMonarchAuthentication } from '../../components/monarchLoginLink';
import { showProgressDialog } from '../../components/progressDialog';
import syncService, { syncAllAccountsToMonarch } from '../../../services/questrade/sync';
import { uploadAllAccountsActivityToMonarch, uploadSingleAccountActivityToMonarch } from '../../../services/questrade/transactions';
import {
  getAccountCreationDate,
  uploadFullBalanceHistoryForAccount,
  uploadFullBalanceHistoryForAllAccounts,
} from '../../../services/questrade/balance';
import { showDatePickerPromise } from '../../components/datePicker';

/**
 * Calculate the start date for a single account sync using the same logic
 * as the all-accounts sync:
 * - Subsequent sync: last sync date minus lookback period
 * - First sync: account creation date
 * - Fallback: 2 weeks ago
 */
export function calculateSingleAccountStartDate(accountId: string): string {
  // Try to get date from last sync with lookback period applied
  const lastDate = calculateFromDateWithLookback('questrade', accountId);
  if (lastDate && /^\d{4}-\d{2}-\d{2}$/.test(lastDate)) {
    debugLog(`Single account sync ${accountId} - using lookback date: ${lastDate}`);
    return lastDate;
  }

  // No last upload date - this is a first sync
  // Use account's creation date if available
  const createdOn = getAccountCreationDate(accountId);
  if (createdOn && /^\d{4}-\d{2}-\d{2}$/.test(createdOn)) {
    debugLog(`Single account sync ${accountId} first sync - using creation date: ${createdOn}`);
    return createdOn;
  }

  // Fallback to 2 weeks ago if no creation date available
  const twoWeeksAgo = formatDate(new Date(Date.now() - 12096e5));
  debugLog(`Single account sync ${accountId} first sync - no creation date, using fallback: ${twoWeeksAgo}`);
  return twoWeeksAgo;
}

const QUESTRADE_PRIMARY_BG = 'var(--ads-color-primary-500, #227c20)';
const QUESTRADE_PRIMARY_HOVER_BG = 'var(--ads-color-primary-600, #217024)';
const QUESTRADE_PRIMARY_ACTIVE_BG = 'var(--ads-color-primary-700, #1c5f1f)';
const QUESTRADE_PRIMARY_DISABLED_BG = 'var(--ads-color-primary-200, #addeaf)';
const QUESTRADE_FONT_FAMILY = '"Open Sans", QuestradeSans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

interface ButtonOptions {
  color?: string;
  hoverColor?: string;
  activeColor?: string;
  fullWidth?: boolean;
  disabled?: boolean;
  id?: string;
  className?: string;
}

interface AccountContext {
  accountId: string;
  accountName: string;
}

/**
 * Creates a styled button matching Questrade's primary pill button design
 * @param text - Button text
 * @param onClick - Click handler
 * @param options - Button options
 * @returns The created button
 */
function createButton(text: string, onClick: ((event: MouseEvent) => void) | null, options: ButtonOptions = {}): HTMLButtonElement {
  const button = document.createElement('button');
  button.textContent = text;
  const baseBg = options.disabled ? QUESTRADE_PRIMARY_DISABLED_BG : (options.color || QUESTRADE_PRIMARY_BG);
  const hoverBg = options.hoverColor || QUESTRADE_PRIMARY_HOVER_BG;
  const activeBg = options.activeColor || QUESTRADE_PRIMARY_ACTIVE_BG;

  button.style.cssText = `
    display: inline-flex;
    align-items: center;
    justify-content: center;
    ${options.fullWidth ? 'width: 100%;' : ''}
    background-color: ${baseBg};
    color: #ffffff;
    border: none;
    border-radius: 1000px;
    padding: 6px 20px;
    min-height: 36px;
    margin: ${options.fullWidth ? '0' : '4px 0'};
    font-family: ${QUESTRADE_FONT_FAMILY};
    font-size: 14px;
    font-weight: 600;
    line-height: 22px;
    box-shadow: none;
    cursor: ${options.disabled ? 'not-allowed' : 'pointer'};
    transition: background-color 0.15s ease;
  `;

  if (options.id) {
    button.id = options.id;
  }

  if (options.className) {
    button.className = options.className;
  }

  button.disabled = Boolean(options.disabled);

  // Add hover/active effects matching Questrade q-button-primary
  button.addEventListener('mouseover', () => {
    if (!button.disabled) {
      button.style.backgroundColor = hoverBg;
    }
  });

  button.addEventListener('mouseout', () => {
    if (!button.disabled) {
      button.style.backgroundColor = baseBg;
    }
  });

  button.addEventListener('mousedown', () => {
    if (!button.disabled) {
      button.style.backgroundColor = activeBg;
    }
  });

  button.addEventListener('mouseup', () => {
    if (!button.disabled) {
      button.style.backgroundColor = hoverBg;
    }
  });

  // Add click handler
  if (onClick && !options.disabled) {
    button.addEventListener('click', onClick);
  }

  return button;
}

/**
 * Creates a date picker with label
 * @param id - Input ID
 * @param label - Label text
 * @param value - Default value
 * @returns Container with label and date picker
 */
function createDatePicker(id: string, label: string, value: string): HTMLDivElement {
  const container = document.createElement('div');
  container.style.cssText = 'margin: 10px 0; display: flex; flex-direction: column; gap: 5px;';

  const labelElement = document.createElement('label');
  labelElement.textContent = label;
  labelElement.htmlFor = id;
  labelElement.style.cssText = 'font-weight: bold; font-size: 14px;';
  container.appendChild(labelElement);

  const input = document.createElement('input');
  input.type = 'date';
  input.id = id;
  input.value = value;
  input.style.cssText = 'padding: 8px; border-radius: 4px; border: 1px solid #ccc; font-size: 14px;';
  container.appendChild(input);

  return container;
}

/**
 * Creates a button group container
 * @returns Button group container
 */
function createButtonGroup(): HTMLDivElement {
  const container = document.createElement('div');
  container.className = 'balance-uploader-button-group';
  container.style.cssText = 'margin: 10px 0; display: flex; flex-wrap: wrap; gap: 5px;';
  return container;
}

/**
 * Busy label of the sync in progress, or null when idle. Kept outside the
 * button because the uiManager rebuilds its container while a sync runs, and a
 * rebuilt button must stay busy.
 */
let activeSyncLabel: string | null = null;
let liveSyncButton: HTMLButtonElement | null = null;

/**
 * Whether a sync started from this tab is still running
 */
export function isQuestradeSyncRunning(): boolean {
  return activeSyncLabel !== null;
}

/**
 * Show the busy (or idle) state on a sync button. The idle label lives in
 * `data-idle-label` so a relabel while busy is not lost.
 */
function renderBusyState(button: HTMLButtonElement): void {
  const busy = activeSyncLabel !== null;
  button.disabled = busy;
  button.textContent = activeSyncLabel ?? (button.dataset.idleLabel as string);
  button.style.backgroundColor = busy ? QUESTRADE_PRIMARY_DISABLED_BG : QUESTRADE_PRIMARY_BG;
  button.style.cursor = busy ? 'not-allowed' : 'pointer';
}

/**
 * Make a button the page's sync button, showing a sync already in progress
 */
function registerSyncButton(button: HTMLButtonElement, idleLabel: string): void {
  button.dataset.idleLabel = idleLabel;
  liveSyncButton = button;
  renderBusyState(button);
}

/**
 * Change a sync button's idle label; shown now unless a sync is running
 */
export function setSyncButtonIdleLabel(button: HTMLButtonElement, label: string): void {
  button.dataset.idleLabel = label;
  if (!isQuestradeSyncRunning()) button.textContent = label;
}

/**
 * Run a sync while the page's sync button shows it is busy. On finish, the
 * button that is on the page then is reset, whichever one that is.
 */
async function runWithBusyButton(sync: () => Promise<void>): Promise<void> {
  // Only a registered button starts a sync, so there is always a live one
  const renderLive = (): void => renderBusyState(liveSyncButton as HTMLButtonElement);
  activeSyncLabel = 'Syncing...';
  renderLive();
  try {
    await sync();
  } finally {
    activeSyncLabel = null;
    renderLive();
  }
}

/**
 * Creates a single-account upload button that responds to state changes.
 * Shows a progress dialog with step-by-step details (same as all-accounts sync).
 * Automatically determines the start date using the same logic as the all-accounts sync:
 * - Subsequent sync: last sync date minus lookback period
 * - First sync: account creation date
 * - Fallback: 2 weeks ago
 * @param fallbackAccountId - Fallback account ID if state is not available
 * @param fallbackAccountName - Fallback account name if state is not available
 * @returns Upload button element
 */
function createSingleAccountUploadButton(fallbackAccountId: string, fallbackAccountName: string): HTMLButtonElement {
  // Sync the account open on the page, with a progress dialog
  const syncAccount = async (): Promise<void> => {
    // Always get current state when button is clicked
    const currentState = stateManager.getState();
    const currentAccountId = currentState.currentAccount.id || fallbackAccountId;
    const currentAccountName = currentState.currentAccount.nickname !== 'unknown'
      ? currentState.currentAccount.nickname
      : fallbackAccountName;

    let progressDialog: ReturnType<typeof showProgressDialog> | null = null;

    try {
      // Automatically calculate dates (same logic as all-accounts sync)
      const fromDate = calculateSingleAccountStartDate(currentAccountId);
      const toDate = getTodayLocal();

      // Create progress dialog for single account (same as Wealthsimple pattern)
      const accountsForDialog = [{
        key: currentAccountId,
        nickname: currentAccountName,
        name: currentAccountName,
      }];
      progressDialog = showProgressDialog(accountsForDialog, `Syncing ${currentAccountName} to Monarch`);

      // Set up cancel callback
      let isCancelled = false;
      progressDialog.onCancel(() => {
        debugLog('Single account sync cancellation requested');
        isCancelled = true;
        toast.show('Sync cancelled by user', 'info');
      });

      // Check for cancellation before sync
      if (isCancelled) {
        progressDialog.hideCancel();
        return;
      }

      // Sync account with progress dialog (balance + positions + orders + activity)
      await syncService.syncAccountToMonarch(
        currentAccountId,
        currentAccountName,
        fromDate,
        toDate,
        progressDialog,
      );

      // Show success summary
      progressDialog.showSummary({ success: 1, failed: 0, skipped: 0 });
      progressDialog.hideCancel();
    } catch (error) {
      debugLog('Error in single account sync:', error);
      toast.show(`Sync failed: ${(error as Error).message}`, 'error');

      if (progressDialog) {
        progressDialog.showSummary({ success: 0, failed: 1, skipped: 0 });
        progressDialog.hideCancel();
      }
    }
  };

  // Create button with initial text
  const button = createButton(`Upload ${fallbackAccountName} to Monarch`, async () => {
    // Check Monarch authentication before proceeding
    const authenticated = await ensureMonarchAuthentication(null, 'upload balance history');
    if (!authenticated) {
      return; // User cancelled authentication
    }

    await runWithBusyButton(syncAccount);
  }, { fullWidth: true });

  registerSyncButton(button, `Upload ${fallbackAccountName} to Monarch`);
  return button;
}

/**
 * Creates a bulk upload button for processing multiple accounts
 * @param accounts - List of accounts to process
 * @returns Bulk upload button
 */
function createBulkUploadButton(accounts: unknown[]): HTMLButtonElement {
  if (!accounts || accounts.length === 0) {
    return createButton('No Accounts Available', null, { disabled: true, fullWidth: true });
  }

  const button = createButton(`Sync All ${accounts.length} Accounts`, async () => {
    // Check Monarch authentication before proceeding
    const authenticated = await ensureMonarchAuthentication(null, 'sync all accounts');
    if (!authenticated) {
      return; // User cancelled authentication
    }

    await runWithBusyButton(async () => {
      try {
        // Call the comprehensive sync function (balance + positions)
        await syncAllAccountsToMonarch();
      } catch (error) {
        toast.show(`Error: ${(error as Error).message}`, 'error');
        debugLog('Error in bulk sync:', error);
      }
    });
  }, { fullWidth: true });

  registerSyncButton(button, `Sync All ${accounts.length} Accounts`);
  return button;
}

/**
 * Creates a testing section with development-only features
 * Only visible when Development Mode is enabled
 * @param accountContext - Optional account context for single account page
 * @returns Testing section container or null if not in development mode
 */
export function createTestingSection(accountContext: AccountContext | null = null): HTMLDivElement | null {
  // Only show testing section when Development Mode is enabled
  const isDevelopmentMode = GM_getValue(STORAGE.DEVELOPMENT_MODE, false);
  if (!isDevelopmentMode) {
    return null;
  }

  // Create collapsible testing section
  const testingSection = document.createElement('div');
  testingSection.id = 'questrade-testing-section';
  testingSection.style.cssText = `
    border: 1px solid var(--mu-border, #ced6e2);
    border-radius: 8px;
    margin: 12px 0 0;
    background-color: var(--mu-bg-secondary, #f7f9fb);
    overflow: hidden;
  `;

  // Create toggle header for testing section
  const testingHeader = document.createElement('div');
  testingHeader.id = 'questrade-testing-header';
  testingHeader.style.cssText = `
    padding: 8px 12px;
    background-color: var(--mu-bg-tertiary, #f0f0f0);
    border-bottom: 1px solid var(--mu-border, #ddd);
    cursor: pointer;
    user-select: none;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 13px;
    font-weight: 500;
    color: var(--mu-text-secondary, #666);
  `;

  const testingTitle = document.createElement('span');
  testingTitle.id = 'questrade-testing-title';
  testingTitle.textContent = '🧪 Testing (for development only)';

  const testingToggle = document.createElement('span');
  testingToggle.id = 'questrade-testing-toggle';
  testingToggle.textContent = '▼';
  testingToggle.style.cssText = 'transition: transform 0.2s ease; font-size: 12px; transform: rotate(-90deg);';

  testingHeader.appendChild(testingTitle);
  testingHeader.appendChild(testingToggle);

  // Create collapsible content container
  const testingContent = document.createElement('div');
  testingContent.id = 'questrade-testing-content';
  testingContent.style.cssText = `
    padding: 12px;
    display: none;
  `;

  // Create description based on context (single account vs all accounts)
  const description = document.createElement('div');
  description.id = 'questrade-testing-description';
  description.style.cssText = `
    font-size: 12px;
    color: var(--mu-warning-text, #666);
    margin-bottom: 12px;
    padding: 8px;
    background-color: var(--mu-warning-bg, #fff3cd);
    border: 1px solid var(--mu-warning-border, #ffeaa7);
    border-radius: 4px;
  `;

  if (accountContext) {
    // Single account page - show single account buttons
    description.textContent = 'Development testing options for this account. Upload complete balance history or activity transactions.';
    testingContent.appendChild(description);

    // Create button container for better layout
    const buttonContainer = document.createElement('div');
    buttonContainer.id = 'questrade-testing-button-container';
    buttonContainer.style.cssText = 'display: flex; flex-wrap: wrap; gap: 8px;';

    // Create Upload All Balance History button for single account
    const uploadFullBalanceButton = createButton('Upload All Balance History', async () => {
      // Check Monarch authentication before proceeding
      const authenticated = await ensureMonarchAuthentication(null, 'upload full balance history');
      if (!authenticated) {
        return; // User cancelled authentication
      }

      // Get current account info from state (may have been updated since page load)
      const currentState = stateManager.getState();
      const currentAccountId = currentState.currentAccount.id || accountContext.accountId;
      const currentAccountName = currentState.currentAccount.nickname !== 'unknown'
        ? currentState.currentAccount.nickname
        : accountContext.accountName;

      try {
        // Get account creation date for default
        const creationDate = getAccountCreationDate(currentAccountId);
        const defaultDate = creationDate || '2020-01-01';

        // Show date picker with creation date as default
        const selectedDate = await showDatePickerPromise(
          defaultDate,
          `Select start date for ${currentAccountName} balance history`,
        );

        if (!selectedDate) {
          toast.show('Upload cancelled.', 'info');
          return;
        }

        // Disable button while uploading
        uploadFullBalanceButton.disabled = true;
        uploadFullBalanceButton.textContent = 'Uploading...';
        uploadFullBalanceButton.style.opacity = '0.6';
        uploadFullBalanceButton.style.cursor = 'not-allowed';

        debugLog(`Starting full balance history upload for ${currentAccountName} from ${selectedDate}...`);

        // Call the single account upload function
        await uploadFullBalanceHistoryForAccount(currentAccountId, currentAccountName, selectedDate);
      } catch (error) {
        debugLog('Error in upload full balance history:', error);
        toast.show(`Upload failed: ${(error as Error).message}`, 'error');
      } finally {
        // Re-enable button
        uploadFullBalanceButton.disabled = false;
        uploadFullBalanceButton.textContent = 'Upload All Balance History';
        uploadFullBalanceButton.style.opacity = '1';
        uploadFullBalanceButton.style.cursor = 'pointer';
      }
    }, { color: '#5a6268', id: 'questrade-upload-full-balance-btn' });

    buttonContainer.appendChild(uploadFullBalanceButton);

    // Create Upload Activity button for single account
    const uploadActivityButton = createButton('Upload Activity', async () => {
      // Check Monarch authentication before proceeding
      const authenticated = await ensureMonarchAuthentication(null, 'upload activity');
      if (!authenticated) {
        return; // User cancelled authentication
      }

      // Get current account info from state (may have been updated since page load)
      const currentState = stateManager.getState();
      const currentAccountId = currentState.currentAccount.id || accountContext.accountId;
      const currentAccountName = currentState.currentAccount.nickname !== 'unknown'
        ? currentState.currentAccount.nickname
        : accountContext.accountName;

      try {
        // Disable button while uploading
        uploadActivityButton.disabled = true;
        uploadActivityButton.textContent = 'Uploading...';
        uploadActivityButton.style.opacity = '0.6';
        uploadActivityButton.style.cursor = 'not-allowed';

        debugLog(`Starting upload activity for account ${currentAccountName} (${currentAccountId})...`);

        // Call the single account upload function
        await uploadSingleAccountActivityToMonarch(currentAccountId, currentAccountName);
      } catch (error) {
        debugLog('Error in upload activity:', error);
        toast.show(`Upload failed: ${(error as Error).message}`, 'error');
      } finally {
        // Re-enable button
        uploadActivityButton.disabled = false;
        uploadActivityButton.textContent = 'Upload Activity';
        uploadActivityButton.style.opacity = '1';
        uploadActivityButton.style.cursor = 'pointer';
      }
    }, { color: '#6c757d', id: 'questrade-upload-activity-btn' });

    buttonContainer.appendChild(uploadActivityButton);
    testingContent.appendChild(buttonContainer);
  } else {
    // All accounts page - show all accounts buttons
    description.textContent = 'Development testing options for all accounts. Upload complete balance history or activity transactions.';
    testingContent.appendChild(description);

    // Create button container for better layout
    const buttonContainer = document.createElement('div');
    buttonContainer.id = 'questrade-testing-all-button-container';
    buttonContainer.style.cssText = 'display: flex; flex-wrap: wrap; gap: 8px;';

    // Create Upload All Balance History button for all accounts
    const uploadAllFullBalanceButton = createButton('Upload All Balance History', async () => {
      // Check Monarch authentication before proceeding
      const authenticated = await ensureMonarchAuthentication(null, 'upload full balance history');
      if (!authenticated) {
        return; // User cancelled authentication
      }

      try {
        // Disable button while uploading
        uploadAllFullBalanceButton.disabled = true;
        uploadAllFullBalanceButton.textContent = 'Uploading...';
        uploadAllFullBalanceButton.style.opacity = '0.6';
        uploadAllFullBalanceButton.style.cursor = 'not-allowed';

        debugLog('Starting full balance history upload for all Questrade accounts...');

        // Call the all accounts upload function (it handles date picker internally)
        await uploadFullBalanceHistoryForAllAccounts();
      } catch (error) {
        debugLog('Error in upload all full balance history:', error);
        toast.show(`Upload failed: ${(error as Error).message}`, 'error');
      } finally {
        // Re-enable button
        uploadAllFullBalanceButton.disabled = false;
        uploadAllFullBalanceButton.textContent = 'Upload All Balance History';
        uploadAllFullBalanceButton.style.opacity = '1';
        uploadAllFullBalanceButton.style.cursor = 'pointer';
      }
    }, { color: '#5a6268', id: 'questrade-upload-all-full-balance-btn' });

    buttonContainer.appendChild(uploadAllFullBalanceButton);

    // Create Upload All Activity button
    const uploadAllActivityButton = createButton('Upload All Activity', async () => {
      // Check Monarch authentication before proceeding
      const authenticated = await ensureMonarchAuthentication(null, 'upload all activity');
      if (!authenticated) {
        return; // User cancelled authentication
      }

      try {
        // Disable button while uploading
        uploadAllActivityButton.disabled = true;
        uploadAllActivityButton.textContent = 'Uploading...';
        uploadAllActivityButton.style.opacity = '0.6';
        uploadAllActivityButton.style.cursor = 'not-allowed';

        debugLog('Starting upload all activity for all Questrade accounts...');

        // Call the comprehensive upload function
        await uploadAllAccountsActivityToMonarch();
      } catch (error) {
        debugLog('Error in upload all activity:', error);
        toast.show(`Upload failed: ${(error as Error).message}`, 'error');
      } finally {
        // Re-enable button
        uploadAllActivityButton.disabled = false;
        uploadAllActivityButton.textContent = 'Upload All Activity';
        uploadAllActivityButton.style.opacity = '1';
        uploadAllActivityButton.style.cursor = 'pointer';
      }
    }, { color: '#6c757d', id: 'questrade-upload-all-activity-btn' });

    buttonContainer.appendChild(uploadAllActivityButton);
    testingContent.appendChild(buttonContainer);
  }

  // Add toggle functionality
  testingHeader.addEventListener('click', () => {
    const isCollapsed = testingContent.style.display === 'none';
    testingContent.style.display = isCollapsed ? 'block' : 'none';
    testingToggle.style.transform = isCollapsed ? 'rotate(0deg)' : 'rotate(-90deg)';
  });

  // Assemble testing section
  testingSection.appendChild(testingHeader);
  testingSection.appendChild(testingContent);

  return testingSection;
}

export default {
  createButton,
  createDatePicker,
  createButtonGroup,
  createSingleAccountUploadButton,
  createBulkUploadButton,
  createTestingSection,
  setSyncButtonIdleLabel,
};