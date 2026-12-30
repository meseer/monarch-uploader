/**
 * Monarch Login Link Component
 * Creates clickable links that open Monarch login in popup and detect successful authentication
 */

import { debugLog } from '../../core/utils';
import { API } from '../../core/config';
import authService from '../../services/auth';
import stateManager from '../../core/state';
import toast from '../toast';

/** Whether requests to Monarch can work: somebody signed in, and that has not expired */
export const isMonarchConnected = (): boolean => authService.checkMonarchAuth().authenticated;

/**
 * Create a clickable "Not connected" link that opens Monarch login popup
 * @param text - The text to display for the link
 * @param onSuccess - Callback function to execute after successful login
 * @returns Clickable link element
 */
export function createMonarchLoginLink(text = 'Monarch: Connect', onSuccess: (() => void) | null = null): HTMLElement {
  const link = document.createElement('span');
  link.textContent = text;
  link.style.cssText = `
    color: #dc3545;
    cursor: pointer;
    text-decoration: underline;
    transition: color 0.2s;
  `;

  link.addEventListener('mouseenter', () => {
    link.style.color = '#a71e2a';
  });

  link.addEventListener('mouseleave', () => {
    link.style.color = '#dc3545';
  });

  link.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openMonarchLoginPopup(onSuccess);
  });

  return link;
}

/**
 * Open Monarch login in a popup window and monitor for successful authentication
 * @param onSuccess - Callback function to execute after successful login
 * @param onCancel - Callback when the login ends without credentials: the popup
 *   was blocked or closed, the 10-minute wait expired, or opening it failed
 * @param signal - Stops the wait. Whoever gives one says in a dialog what is going on, so no toast does.
 */
export function openMonarchLoginPopup(
  onSuccess: (() => void) | null = null,
  onCancel: (() => void) | null = null,
  signal?: AbortSignal,
): void {
  try {
    debugLog('Opening Monarch login popup...');

    const width = 500;
    const height = 600;
    const left = Math.round((window.screen.width - width) / 2);
    const top = Math.round((window.screen.height - height) / 2);

    const popupFeatures = [
      `width=${width}`,
      `height=${height}`,
      `left=${left}`,
      `top=${top}`,
      'scrollbars=yes',
      'resizable=yes',
      'toolbar=no',
      'menubar=no',
      'location=no',
      'directories=no',
      'status=no',
    ].join(',');

    const popup = window.open(`${API.MONARCH_APP_URL}/dashboard`, 'monarchLogin', popupFeatures);

    if (!popup) {
      toast.show('Popup blocked. Please allow popups for this site and try again.', 'error', 5000);
      onCancel?.();
      return;
    }

    if (!signal) toast.show('Opening Monarch Money login...', 'info', 2000);
    monitorPopupForLogin(popup, onSuccess, onCancel, signal);
  } catch (error) {
    debugLog('Error opening Monarch login popup:', error);
    toast.show('Failed to open login popup', 'error');
    onCancel?.();
  }
}

/**
 * Monitor popup window for successful authentication
 * @param popup - The popup window reference
 * @param onSuccess - Callback function to execute after successful login
 * @param onCancel - Callback when the popup closes or times out without a login
 * @param signal - Stops the monitoring, and leaves the popup open
 */
function monitorPopupForLogin(
  popup: Window,
  onSuccess: (() => void) | null,
  onCancel: (() => void) | null,
  signal?: AbortSignal,
): void {
  let checkInterval: ReturnType<typeof setInterval> | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let isMonitoring = true;

  const cleanup = () => {
    if (checkInterval) {
      clearInterval(checkInterval);
      checkInterval = null;
    }
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    isMonitoring = false;
  };
  signal?.addEventListener('abort', cleanup, { once: true });

  // Check for token every 1 second
  checkInterval = setInterval(() => {
    if (!isMonitoring) return;

    try {
      if (popup.closed) {
        debugLog('Monarch login popup was closed');
        cleanup();

        if (isMonarchConnected()) {
          handleSuccessfulLogin(onSuccess);
        } else {
          onCancel?.();
        }
        return;
      }

      // Not just any credentials: those of an ended session are still stored
      if (isMonarchConnected()) {
        debugLog('Monarch credentials detected, login successful');
        cleanup();

        try {
          popup.close();
        } catch (e) {
          debugLog('Could not close popup:', e);
        }

        handleSuccessfulLogin(onSuccess);
      }
    } catch (error) {
      debugLog('Error monitoring popup:', error);
    }
  }, 1000);

  // Set timeout to stop monitoring after 10 minutes
  timeoutId = setTimeout(() => {
    if (!isMonitoring) return;

    debugLog('Timeout waiting for Monarch login (10 minutes)');
    cleanup();

    try {
      if (!popup.closed) {
        popup.close();
      }
    } catch (e) {
      debugLog('Could not close popup on timeout:', e);
    }

    toast.show('Login timeout. Please try again if needed.', 'warning');
    onCancel?.();
  }, 600000); // 10 minutes

  debugLog('Started monitoring popup for Monarch authentication');
}

/**
 * Handle successful login detection
 * @param onSuccess - Callback function to execute after successful login
 */
function handleSuccessfulLogin(onSuccess: (() => void) | null): void {
  debugLog('Handling successful Monarch login');

  toast.show('Successfully connected to Monarch Money!', 'info', 3000);
  stateManager.notifyListeners('auth');

  if (typeof onSuccess === 'function') {
    try {
      onSuccess();
    } catch (error) {
      debugLog('Error in login success callback:', error);
    }
  }
}

/**
 * Let the user sign in to Monarch in a window. Must run inside the click, or the browser blocks the window.
 * @param signal - Stops the wait
 * @returns Whether somebody is signed in. Not when stopped, or when the window was blocked or closed before.
 */
export function signInToMonarch(signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(false), { once: true });
    openMonarchLoginPopup(
      () => resolve(true),
      () => resolve(false),
      signal,
    );
  });
}
