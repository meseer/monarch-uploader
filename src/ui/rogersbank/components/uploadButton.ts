/**
 * Rogers Bank Upload Button Component
 * Creates upload button styled for Rogers Bank branding
 */

import { debugLog } from '../../../core/utils';
import { COLORS } from '../../../core/config';
import rogersbank from '../../../api/rogersbank';
import toast from '../../toast';
import { uploadRogersBankToMonarch } from '../../../services/rogersbank-upload';
import { ensureMonarchAuthentication } from '../../components/monarchLoginLink';

interface ButtonOptions {
  color?: string;
  hoverColor?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
}

interface UploadResult {
  success?: boolean;
  data?: {
    transactions?: TransactionData[];
    fromDate?: string;
    toDate?: string;
    monarchAccountName?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface TransactionData {
  date?: string;
  merchant?: {
    name?: string;
    categoryDescription?: string;
    category?: string;
    [key: string]: unknown;
  };
  amount?: {
    value?: number;
    currency?: string;
    [key: string]: unknown;
  };
  activityStatus?: string;
  activityType?: string;
  referenceNumber?: string;
  [key: string]: unknown;
}

/**
 * Creates a styled button for Rogers Bank
 */
function createRogersBankButton(text: string, onClick: ((event: MouseEvent) => void) | null, options: ButtonOptions = {}): HTMLButtonElement {
  const button = document.createElement('button');
  button.textContent = text;
  button.style.cssText = `
    background-color: ${options.color || COLORS.ROGERSBANK_BRAND};
    color: white;
    border: none;
    border-radius: 4px;
    padding: 10px 16px;
    margin: 5px 0;
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.2s ease;
    box-shadow: 0 2px 4px rgba(218, 41, 28, 0.2);
    ${options.disabled ? 'opacity: 0.6; cursor: not-allowed;' : ''}
  `;

  if (options.id) {
    button.id = options.id;
  }

  if (options.className) {
    button.className = options.className;
  }

  button.disabled = Boolean(options.disabled);

  // Add hover effect
  button.addEventListener('mouseover', () => {
    if (!button.disabled) {
      button.style.backgroundColor = options.hoverColor || '#b5241f';
      button.style.transform = 'translateY(-1px)';
      button.style.boxShadow = '0 4px 8px rgba(218, 41, 28, 0.3)';
    }
  });

  button.addEventListener('mouseout', () => {
    if (!button.disabled) {
      button.style.backgroundColor = options.color || COLORS.ROGERSBANK_BRAND;
      button.style.transform = 'translateY(0)';
      button.style.boxShadow = '0 2px 4px rgba(218, 41, 28, 0.2)';
    }
  });

  // Add click handler
  if (onClick && !options.disabled) {
    button.addEventListener('click', onClick);
  }

  return button;
}

const UPLOAD_LABEL = 'Upload to Monarch';

/**
 * Whether an upload started from this page is running. Kept outside the button
 * because the UI manager rebuilds the button on every auth state change, and
 * each Monarch API call during an upload is one; a rebuilt button must stay busy.
 */
let uploadInProgress = false;
let liveUploadButton: HTMLButtonElement | null = null;

/**
 * Show the busy (or idle) state on the upload button
 */
function renderBusyState(button: HTMLButtonElement): void {
  button.disabled = uploadInProgress;
  button.style.opacity = uploadInProgress ? '0.6' : '1';
  button.style.cursor = uploadInProgress ? 'not-allowed' : 'pointer';
  button.textContent = uploadInProgress ? 'Processing...' : UPLOAD_LABEL;
}

/**
 * Creates the main upload button for Rogers Bank
 */
export function createRogersBankUploadButton(): HTMLElement {
  const container = document.createElement('div');
  container.className = 'rogersbank-upload-button-container';
  container.style.cssText = 'margin: 8px 0;';

  // Check authentication status
  const authStatus = rogersbank.checkRogersBankAuth();

  if (!authStatus.authenticated) {
    // Credentials are held in memory only, so this state is shown after every
    // page load until Rogers Bank's own API requests have been captured. The UI
    // manager rebuilds this button when capture happens.
    const message = document.createElement('div');
    message.id = 'rogersbank-credentials-waiting-message';
    message.textContent = 'Waiting for Rogers Bank credentials to be captured...';
    message.style.cssText = `
      padding: 8px 12px;
      background-color: #fff3cd;
      color: #856404;
      border: 1px solid #ffeaa7;
      border-radius: 4px;
      font-size: 13px;
      margin: 5px 0;
    `;

    const helpText = document.createElement('div');
    helpText.id = 'rogersbank-credentials-waiting-help';
    helpText.textContent = 'Navigate to your Rogers Bank account page to capture credentials automatically. '
      + 'They are kept for this page only and are captured again after a reload.';
    helpText.style.cssText = `
      padding: 4px 12px;
      font-size: 12px;
      color: #666;
      font-style: italic;
    `;

    container.appendChild(message);
    container.appendChild(helpText);
    return container;
  }

  // Create upload button with actual functionality
  const uploadButton = createRogersBankButton(UPLOAD_LABEL, async () => {
    // Go busy before anything async. A second click while the first is still
    // waiting on the Monarch login would otherwise start a second upload of the
    // same transactions once the login completes.
    if (uploadInProgress) return;
    uploadInProgress = true;
    renderBusyState(liveUploadButton as HTMLButtonElement);

    try {
      // Check Monarch authentication before proceeding
      const authenticated = await ensureMonarchAuthentication(null, 'upload Rogers Bank transactions');
      if (!authenticated) {
        return; // Login cancelled or failed; the finally block re-enables the button
      }

      debugLog('Rogers Bank upload button clicked');

      // Call the upload service
      const result: UploadResult = await uploadRogersBankToMonarch();

      if (result.success && result.data) {
        debugLog('Transaction upload completed', {
          fromDate: result.data.fromDate,
          toDate: result.data.toDate,
          transactionCount: result.data.transactions?.length ?? 0,
          monarchAccountName: result.data.monarchAccountName,
        });
      }
    } catch (error) {
      debugLog('Error during transaction upload:', error);
      toast.show('Failed to upload transactions', 'error');
    } finally {
      // Re-enable whichever button is on the page now
      uploadInProgress = false;
      renderBusyState(liveUploadButton as HTMLButtonElement);
    }
  }, { color: '#28a745', id: 'rogersbank-upload-button' }); // Green color for upload action

  liveUploadButton = uploadButton;
  renderBusyState(uploadButton);
  container.appendChild(uploadButton);

  return container;
}

