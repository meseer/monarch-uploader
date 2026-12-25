/**
 * Fistful Sign-In
 * What the settings and the offer during a sync share: the window, the wait, and how they look
 */

import { API } from '../../core/config';
import { debugLog } from '../../core/utils';
import { waitForFistfulConnection, type FistfulConnection } from '../../services/fistful';
import toast from '../toast';

// The logo of fistful.app. The bars take the lighter blue it has on dark backgrounds, so they can be seen in both themes
export const FISTFUL_LOGO = `<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true" style="vertical-align: -3px;" fill="#35488f">
  <rect x="2" y="24" width="7" height="22" rx="3.5"/><rect x="11.25" y="10" width="7" height="36" rx="3.5"/>
  <rect x="20.5" y="2" width="7" height="44" rx="3.5"/><rect x="29.75" y="7" width="7" height="39" rx="3.5"/>
  <rect x="39" y="17" width="7" height="29" rx="3.5" fill="#f5b700"/>
</svg>`;

// For pages where the theme's variables are missing
const STATUS_FALLBACKS = {
  success: { bg: '#d4edda', border: '#c3e6cb', text: '#155724' },
  error: { bg: '#f8d7da', border: '#f5c6cb', text: '#721c24' },
};

const BUTTON_STYLE = `
  padding: 10px 16px;
  border: none;
  border-radius: 4px;
  color: white;
  cursor: pointer;
  font-size: 14px;
  font-weight: 500;
`;

export function createButton(id: string, text: string, background: string, onClick: () => unknown): HTMLButtonElement {
  const button = document.createElement('button');
  button.id = id;
  button.textContent = text;
  button.style.cssText = `${BUTTON_STYLE} background: ${background};`;
  button.addEventListener('click', onClick);
  return button;
}

export function createStatus(text: string, kind: 'success' | 'error' | 'neutral'): HTMLElement {
  const status = document.createElement('div');
  status.id = 'fistful-status';
  status.setAttribute('role', 'status');
  const colors = kind === 'neutral'
    ? 'background-color: var(--mu-bg-secondary, #f8f9fa); border: 1px solid var(--mu-border, #e0e0e0);'
    : `background-color: var(--mu-status-${kind}-bg, ${STATUS_FALLBACKS[kind].bg}); border: 1px solid var(--mu-status-${kind}-border, ${STATUS_FALLBACKS[kind].border}); color: var(--mu-status-${kind}-text, ${STATUS_FALLBACKS[kind].text});`;
  status.style.cssText = `padding: 12px; margin: 15px 0; border-radius: 6px; font-weight: 500; ${colors}`;
  status.textContent = text;
  return status;
}

export function createPrivacyLink(id: string): HTMLAnchorElement {
  const link = document.createElement('a');
  link.id = id;
  link.href = `${API.FISTFUL_URL}/privacy`;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = 'What Fistful keeps about you';
  link.style.cssText = 'color: inherit;';
  return link;
}

/** Open fistful.app's connect page. Must run inside the click, or the browser blocks the window. */
function openConnectWindow(): Window | null {
  const width = 520;
  const height = 720;
  const left = Math.round((window.screen.width - width) / 2);
  const top = Math.round((window.screen.height - height) / 2);
  return window.open(`${API.FISTFUL_URL}/connect`, 'fistfulConnect', `width=${width},height=${height},left=${left},top=${top},scrollbars=yes,resizable=yes`);
}

function closeWindow(signInWindow: Window): void {
  try {
    signInWindow.close();
  } catch (error) {
    debugLog('Could not close the Fistful window:', error);
  }
}

export type SignInResult =
  | { outcome: 'signedIn'; connection: FistfulConnection }
  | { outcome: 'notSignedIn' }
  | { outcome: 'updateNeeded' };

/**
 * Open the sign-in window and wait until somebody has signed in there.
 * Must run inside the click, or the browser blocks the window.
 * @param signal - Stops the wait
 * @param onOpened - Runs once the window is open
 */
export async function signInWithGoogle(signal: AbortSignal, onOpened: () => void): Promise<SignInResult> {
  const signInWindow = openConnectWindow();
  if (!signInWindow) {
    toast.show('Popup blocked. Please allow popups for this site and try again.', 'error', 5000);
    return { outcome: 'notSignedIn' };
  }
  onOpened();
  let connection: FistfulConnection | null;
  try {
    connection = await waitForFistfulConnection(signal);
  } catch (error) {
    // The wait goes on after any other error
    debugLog('Error signing in to Fistful:', error);
    closeWindow(signInWindow);
    return { outcome: 'updateNeeded' };
  }
  if (!connection) return { outcome: 'notSignedIn' };
  closeWindow(signInWindow);
  return { outcome: 'signedIn', connection };
}
