/**
 * Settings Modal: Fistful
 * The on/off choice on the General tab, and the tab that connects this browser
 */

import { API } from '../../core/config';
import { debugLog } from '../../core/utils';
import {
  disableFistful,
  disconnectFistful,
  enableFistful,
  FistfulUpdateNeededError,
  getFistfulConnection,
  isFistfulEnabled,
  waitForFistfulConnection,
  type FistfulConnection,
} from '../../services/fistful';
import toast from '../toast';
import { createSection, createToggleSwitch, showConfirmDialog } from './settingsModalHelpers';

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

/**
 * Render the General tab section that turns Fistful on or off
 * @param onChange - Called after the choice changed, to redraw the tab list
 */
export function renderFistfulToggleSection(container: HTMLElement, onChange: (isEnabled: boolean) => void): void {
  const section = createSection('Fistful', '✊', 'Optional: sign in with Google to connect this browser. New accounts are by invitation for now');

  const row = document.createElement('div');
  row.id = 'settings-fistful-container';
  row.style.cssText = 'display: flex; align-items: center; justify-content: space-between; padding: 12px 15px; background: var(--mu-bg-secondary, #f8f9fa); border-radius: 8px; border: 1px solid var(--mu-border, #e0e0e0);';

  const label = document.createElement('div');
  label.innerHTML = `
    <div style="font-weight: 500; font-size: 14px; margin-bottom: 4px;">Use Fistful</div>
    <div style="font-size: 12px; color: var(--mu-text-secondary, #666);">Adds a Fistful tab. Your uploads to Monarch stay as they are</div>
  `;

  const toggle = createToggleSwitch(isFistfulEnabled(), async (isEnabled: boolean) => {
    if (isEnabled) {
      enableFistful();
      onChange(true);
      return;
    }
    // The choice is stored at once, so redraw now. By the time Fistful answers, the user may have closed the settings or moved on
    const disconnected = disableFistful();
    onChange(false);
    if (!await disconnected && !isFistfulEnabled()) {
      toast.show(`Fistful is off, but could not be reached. Disconnect this browser at ${API.FISTFUL_URL}`, 'warning', 6000);
    }
  }, false);
  toggle.id = 'settings-fistful-toggle';

  row.append(label, toggle);
  section.appendChild(row);
  container.appendChild(section);
}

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

function createNote(text: string): HTMLElement {
  const note = document.createElement('p');
  note.style.cssText = 'font-size: 13px; color: var(--mu-text-secondary, #666); margin: 0 0 15px 0; line-height: 1.4;';
  note.textContent = text;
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

function showConnected(body: HTMLElement, connection: FistfulConnection): void {
  const until = new Date(connection.expiresAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  const button = createButton('fistful-disconnect-button', 'Disconnect', '#dc3545', disconnect);
  async function disconnect(): Promise<void> {
    button.disabled = true;
    try {
      if (!await showConfirmDialog('Disconnect this browser from Fistful? Uploads to Monarch keep working.', 'Disconnect')) return;
      await disconnectFistful();
      toast.show('Disconnected from Fistful', 'info');
      showDisconnected(body);
    } catch (error) {
      debugLog('Error disconnecting from Fistful:', error);
      toast.show('Could not reach Fistful. This browser is still connected', 'error');
    } finally {
      button.disabled = false;
    }
  }
  body.replaceChildren(
    createStatus(`Connected to Fistful as ${connection.personName}`, 'success'),
    createNote(`This browser is "${connection.browserLabel}" there, and stays connected until ${until}. No bank data is sent there.`),
    button,
  );
}

function showWaiting(body: HTMLElement, onCancel: () => void): void {
  body.replaceChildren(
    createStatus('Waiting for you to finish in the Fistful window', 'neutral'),
    createNote('Sign in there with Google, then choose Connect. This page notices by itself.'),
    createButton('fistful-cancel-button', 'Cancel', '#6c757d', onCancel),
  );
}

async function connect(body: HTMLElement): Promise<void> {
  const connectWindow = openConnectWindow();
  if (!connectWindow) {
    toast.show('Popup blocked. Please allow popups for this site and try again.', 'error', 5000);
    return;
  }

  const wait = new AbortController();
  showWaiting(body, () => wait.abort());
  // Stop asking once the settings are closed or another tab is shown
  const watcher = setInterval(() => { if (!body.isConnected) wait.abort(); }, 1000);
  const connection = await waitForFistfulConnection(wait.signal);
  clearInterval(watcher);

  if (!connection) {
    showDisconnected(body);
    return;
  }
  try {
    connectWindow.close();
  } catch (error) {
    debugLog('Could not close the Fistful window:', error);
  }
  toast.show(`Connected to Fistful as ${connection.personName}`, 'info', 3000);
  showConnected(body, connection);
}

function showDisconnected(body: HTMLElement): void {
  body.replaceChildren(
    createStatus('This browser is not connected', 'error'),
    createNote('You sign in with Google on fistful.app. The uploader never sees your Google sign-in, and stores no password or key for it.'),
    createButton('fistful-connect-button', 'Sign in with Google', '#0073b1', () => connect(body)),
  );
}

async function showCurrentConnection(body: HTMLElement): Promise<void> {
  body.replaceChildren(createStatus('Checking the connection', 'neutral'));
  try {
    const connection = await getFistfulConnection();
    if (connection) showConnected(body, connection);
    else showDisconnected(body);
  } catch (error) {
    debugLog('Error checking the Fistful connection:', error);
    if (error instanceof FistfulUpdateNeededError) {
      body.replaceChildren(createStatus('Update Monarch Uploader to use Fistful', 'error'));
      return;
    }
    body.replaceChildren(
      createStatus('Fistful could not be reached', 'error'),
      createButton('fistful-retry-button', 'Try again', '#0073b1', () => showCurrentConnection(body)),
    );
  }
}

/** Render the Fistful tab: who this browser is connected to, or how to connect */
export function renderFistfulTab(container: HTMLElement): void {
  const section = createSection('Connection', '🔗', 'Who this browser is connected to on Fistful');
  const body = document.createElement('div');
  body.id = 'fistful-connection-container';
  section.appendChild(body);
  container.appendChild(section);
  showCurrentConnection(body);
}
