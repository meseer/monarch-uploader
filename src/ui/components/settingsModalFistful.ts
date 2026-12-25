/**
 * Settings Modal: Fistful
 * The section on the General tab where the user signs in, or sees who is signed in
 */

import { API } from '../../core/config';
import { debugLog } from '../../core/utils';
import {
  disconnectFistful,
  FistfulUpdateNeededError,
  getFistfulConnection,
  isFistfulEnabled,
  waitForFistfulConnection,
  type FistfulConnection,
} from '../../services/fistful';
import toast from '../toast';
import { createSection } from './settingsModalHelpers';

// The logo of fistful.app. The bars take the lighter blue it has on dark backgrounds, so they can be seen in both themes
const LOGO = `<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true" style="vertical-align: -3px;" fill="#35488f">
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

function createButton(id: string, text: string, background: string, onClick: () => unknown): HTMLButtonElement {
  const button = document.createElement('button');
  button.id = id;
  button.textContent = text;
  button.style.cssText = `${BUTTON_STYLE} background: ${background};`;
  button.addEventListener('click', onClick);
  return button;
}

function createStatus(text: string, kind: 'success' | 'error' | 'neutral'): HTMLElement {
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

function createPrivacyNote(): HTMLElement {
  const link = document.createElement('a');
  link.id = 'fistful-privacy-link';
  link.href = `${API.FISTFUL_URL}/privacy`;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = 'What Fistful keeps about you';
  link.style.cssText = 'color: inherit;';
  const note = document.createElement('p');
  note.style.cssText = 'font-size: 13px; color: var(--mu-text-secondary, #666); margin: 10px 0 0 0; line-height: 1.4;';
  note.appendChild(link);
  return note;
}

/** Open fistful.app's connect page. Must run inside the click, or the browser blocks the window. */
function openConnectWindow(): Window | null {
  const width = 520;
  const height = 720;
  const left = Math.round((window.screen.width - width) / 2);
  const top = Math.round((window.screen.height - height) / 2);
  return window.open(`${API.FISTFUL_URL}/connect`, 'fistfulConnect', `width=${width},height=${height},left=${left},top=${top},scrollbars=yes,resizable=yes`);
}

function showSignedIn(body: HTMLElement, connection: FistfulConnection): void {
  const button = createButton('fistful-sign-out-button', 'Sign out', '#6c757d', async () => {
    button.disabled = true;
    try {
      await disconnectFistful();
      showSignedOut(body);
    } catch (error) {
      debugLog('Error signing out of Fistful:', error);
      toast.show('Could not reach Fistful. You are still signed in', 'error');
      button.disabled = false;
    }
  });
  body.replaceChildren(createStatus(`Signed in as ${connection.personName}`, 'success'), button);
}

function showSignedOut(body: HTMLElement): void {
  body.replaceChildren(createButton('fistful-sign-in-button', 'Sign in with Google', '#0073b1', () => signIn(body)), createPrivacyNote());
}

function closeWindow(signInWindow: Window): void {
  try {
    signInWindow.close();
  } catch (error) {
    debugLog('Could not close the Fistful window:', error);
  }
}

function showUpdateNeeded(body: HTMLElement): void {
  body.replaceChildren(createStatus('Update Monarch Uploader to use Fistful', 'error'));
}

async function signIn(body: HTMLElement): Promise<void> {
  const signInWindow = openConnectWindow();
  if (!signInWindow) {
    toast.show('Popup blocked. Please allow popups for this site and try again.', 'error', 5000);
    return;
  }

  const wait = new AbortController();
  body.replaceChildren(
    createStatus('Finish signing in in the window that opened', 'neutral'),
    createButton('fistful-cancel-button', 'Cancel', '#6c757d', () => wait.abort()),
  );
  // Stop asking once the settings are closed or another tab is shown
  const watcher = setInterval(() => { if (!body.isConnected) wait.abort(); }, 1000);
  let connection: FistfulConnection | null;
  try {
    connection = await waitForFistfulConnection(wait.signal);
  } catch (error) {
    debugLog('Error signing in to Fistful:', error);
    closeWindow(signInWindow);
    showUpdateNeeded(body);
    return;
  } finally {
    clearInterval(watcher);
  }

  if (!connection) {
    showSignedOut(body);
    return;
  }
  closeWindow(signInWindow);
  showSignedIn(body, connection);
}

async function showWhoIsSignedIn(body: HTMLElement): Promise<void> {
  body.replaceChildren(createStatus('Checking who is signed in', 'neutral'));
  try {
    const connection = await getFistfulConnection();
    if (connection) showSignedIn(body, connection);
    else showSignedOut(body);
  } catch (error) {
    debugLog('Error checking the Fistful connection:', error);
    if (error instanceof FistfulUpdateNeededError) {
      showUpdateNeeded(body);
      return;
    }
    body.replaceChildren(
      createStatus('Fistful could not be reached', 'error'),
      createButton('fistful-retry-button', 'Try again', '#0073b1', () => showWhoIsSignedIn(body)),
    );
  }
}

/** Render the Fistful section. Asks Fistful who is signed in only if somebody signed in here before. */
export function renderFistfulSection(container: HTMLElement): void {
  const section = createSection('Fistful', LOGO, 'Optional. Your uploads to Monarch stay as they are');
  const body = document.createElement('div');
  body.id = 'settings-fistful-container';
  section.appendChild(body);
  container.appendChild(section);
  if (isFistfulEnabled()) showWhoIsSignedIn(body);
  else showSignedOut(body);
}
