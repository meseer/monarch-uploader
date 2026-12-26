/**
 * Fistful Sign-In
 * What the settings and the offer during a sync share: the window, the wait, and how they look
 */

import { API } from '../../core/config';
import { debugLog } from '../../core/utils';
import { countDevice, disconnectFistful, waitForFistfulConnection, type FistfulConnection } from '../../services/fistful';
import { turnOffSetupCopy } from '../../services/setup/setupSession';
import toast from '../toast';

declare function GM_addElement(parent: HTMLElement, tagName: string, attributes: Record<string, string>): HTMLElement;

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

/** For the answer that is not suggested */
export function createPlainButton(id: string, text: string, onClick: () => unknown): HTMLButtonElement {
  const button = createButton(id, text, 'transparent', onClick);
  button.style.color = 'inherit';
  return button;
}

// Google's own button, as its branding guidelines give it. Drawn here, because the banks' pages refuse pictures and fonts from elsewhere
const GOOGLE_G = `<svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true" style="display: block; flex-shrink: 0;">
  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
</svg>`;

/** @param isCompact - A lower button with Google's shorter text, for beside a title */
export function createGoogleButton(id: string, onClick: () => unknown, isCompact = false): HTMLButtonElement {
  const button = document.createElement('button');
  button.id = id;
  button.type = 'button';
  button.style.cssText = `display: inline-flex; align-items: center; justify-content: center; gap: 10px; height: ${isCompact ? 32 : 40}px; padding: 0 12px; box-sizing: border-box; border: 1px solid #747775; border-radius: 4px; background: #ffffff; color: #1f1f1f; cursor: pointer; font: 500 14px/20px "Google Sans", Roboto, Arial, sans-serif; white-space: nowrap; flex-shrink: 0;`;
  button.innerHTML = GOOGLE_G;
  button.append(isCompact ? 'Sign in' : 'Sign in with Google');
  if (isCompact) button.setAttribute('aria-label', 'Sign in with Google');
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

/** The person's Google picture, over their initial for when there is none or it does not load */
function createAvatar({ personName, pictureUrl }: FistfulConnection): HTMLElement {
  const size = 'width: 32px; height: 32px; border-radius: 50%;';
  const avatar = document.createElement('div');
  avatar.id = 'fistful-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  avatar.style.cssText = `${size} position: relative; flex-shrink: 0; display: flex; align-items: center; justify-content: center; background: #35488f; color: white; font-size: 14px; font-weight: 600;`;
  avatar.textContent = [...personName.trim()][0]?.toUpperCase() ?? '';
  if (pictureUrl) {
    try {
      // Not a plain img: the banks' pages refuse pictures from elsewhere. Google is not told which page asks
      const picture = GM_addElement(avatar, 'img', {
        referrerpolicy: 'no-referrer', alt: '', style: `${size} position: absolute; inset: 0; object-fit: cover;`, src: pictureUrl,
      });
      picture.addEventListener('error', () => picture.remove());
    } catch (error) {
      debugLog('Could not show the Google picture:', error);
    }
  }
  return avatar;
}

function createSignOutButton(onSignedOut: () => void): HTMLButtonElement {
  const button = createButton('fistful-sign-out-button', 'Sign out', '#6c757d', async () => {
    button.disabled = true;
    try {
      await disconnectFistful();
      turnOffSetupCopy();
      onSignedOut();
    } catch (error) {
      debugLog('Error signing out of Fistful:', error);
      toast.show('Could not reach Fistful. You are still signed in', 'error');
      button.disabled = false;
    }
  });
  button.style.padding = '8px 12px';
  return button;
}

function createName(connection: FistfulConnection): HTMLElement {
  const name = document.createElement('div');
  name.id = 'fistful-status';
  name.setAttribute('role', 'status');
  name.style.cssText = 'flex: 1; min-width: 0; overflow-wrap: anywhere; font-weight: 500;';
  name.textContent = `Signed in as ${connection.personName}`;
  return name;
}

/** Who is signed in, with their picture and the way out, on one line */
export function createAccountLine(connection: FistfulConnection, onSignedOut: () => void): HTMLElement {
  const account = document.createElement('div');
  account.id = 'fistful-account';
  account.style.cssText = 'display: flex; align-items: center; gap: 10px;';
  account.append(createAvatar(connection), createName(connection), createSignOutButton(onSignedOut));
  return account;
}

/** Only the picture of who is signed in. Pressed, it opens a small menu with the name and the way out. */
export function createAccountMenu(connection: FistfulConnection, onSignedOut: () => void): HTMLElement {
  const account = document.createElement('div');
  account.id = 'fistful-account';
  account.style.cssText = 'position: relative; flex-shrink: 0;';

  const menu = document.createElement('div');
  menu.id = 'fistful-account-menu';
  menu.hidden = true;
  const content = document.createElement('div');
  content.style.cssText = 'position: absolute; top: calc(100% + 6px); right: 0; z-index: 1; display: flex; flex-direction: column; align-items: flex-start; gap: 10px; width: max-content; max-width: 240px; padding: 12px 14px; border: 1px solid var(--mu-border, #e0e0e0); border-radius: 6px; background: var(--mu-bg-primary, white); box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2); font-size: 14px;';
  content.append(createName(connection), createPrivacyLink('fistful-account-privacy-link'), createSignOutButton(() => {
    setOpen(false);
    onSignedOut();
  }));
  menu.appendChild(content);

  const button = document.createElement('button');
  button.id = 'fistful-account-button';
  button.type = 'button';
  button.title = `Signed in to Fistful as ${connection.personName}`;
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-controls', menu.id);
  button.setAttribute('aria-expanded', 'false');
  button.style.cssText = 'display: block; padding: 0; border: none; border-radius: 50%; background: none; cursor: pointer;';
  button.appendChild(createAvatar(connection));

  function onPressElsewhere(event: Event): void {
    if (!account.contains(event.target as Node)) setOpen(false);
  }
  let isMenuOpen = false;
  function setOpen(isOpen: boolean): void {
    isMenuOpen = isOpen;
    menu.hidden = !isOpen;
    button.setAttribute('aria-expanded', String(isOpen));
    if (isOpen) document.addEventListener('click', onPressElsewhere, true);
    else document.removeEventListener('click', onPressElsewhere, true);
  }
  button.addEventListener('click', () => setOpen(!isMenuOpen));
  account.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !isMenuOpen) return;
    event.stopPropagation();
    setOpen(false);
    button.focus();
  });
  account.append(button, menu);
  return account;
}

/** What is always sent */
export function createCountNote(): HTMLElement {
  const note = document.createElement('p');
  note.style.cssText = 'font-size: 13px; color: var(--mu-text-secondary, #666); margin: 12px 0 0 0; line-height: 1.4;';
  note.append('Once a day, this device sends Fistful a random number and the uploader\'s version, so it can be counted. ', createPrivacyLink('fistful-privacy-link'));
  return note;
}

function createPrivacyLink(id: string): HTMLAnchorElement {
  const link = document.createElement('a');
  link.id = id;
  link.href = `${API.FISTFUL_URL}/privacy`;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = 'Privacy';
  link.style.cssText = 'color: inherit;';
  return link;
}

/**
 * Open fistful.app's connect page. Must run inside the click, or the browser blocks the window.
 * @param code - Asks for the key to the setup as well
 */
export function openConnectWindow(code?: string): Window | null {
  const width = 520;
  const height = 720;
  const left = Math.round((window.screen.width - width) / 2);
  const top = Math.round((window.screen.height - height) / 2);
  return window.open(`${API.FISTFUL_URL}/connect${code ? `#${code}` : ''}`, 'fistfulConnect', `width=${width},height=${height},left=${left},top=${top},scrollbars=yes,resizable=yes`);
}

export function closeWindow(signInWindow: Window): void {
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
  countDevice(true);
  closeWindow(signInWindow);
  return { outcome: 'signedIn', connection };
}
