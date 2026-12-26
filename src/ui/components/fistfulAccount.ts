/**
 * Fistful Account
 * Who is signed in to Fistful, with their picture and the way out
 */

import { debugLog } from '../../core/utils';
import { disconnectFistful, type FistfulConnection } from '../../services/fistful';
import { turnOffSetupCopy } from '../../services/setup/setupSession';
import toast from '../toast';
import { createButton, createPrivacyLink } from './fistfulSignIn';
import { leaveSetupCopy } from './setupHome';

declare function GM_addElement(parent: HTMLElement, tagName: string, attributes: Record<string, string>): HTMLElement;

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
        referrerpolicy: 'no-referrer',
        alt: '',
        style: `${size} position: absolute; inset: 0; object-fit: cover;`,
        src: pictureUrl,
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
    if (!(await leaveSetupCopy())) {
      button.disabled = false;
      return;
    }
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
  content.style.cssText =
    'position: absolute; top: calc(100% + 6px); right: 0; z-index: 1; display: flex; flex-direction: column; align-items: flex-start; gap: 10px; width: max-content; max-width: 240px; padding: 12px 14px; border: 1px solid var(--mu-border, #e0e0e0); border-radius: 6px; background: var(--mu-bg-primary, white); box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2); font-size: 14px;';
  content.append(
    createName(connection),
    createPrivacyLink('fistful-account-privacy-link'),
    createSignOutButton(() => {
      setOpen(false);
      onSignedOut();
    }),
  );
  menu.appendChild(content);

  const button = document.createElement('button');
  button.id = 'fistful-account-button';
  button.type = 'button';
  button.title = `Signed in to Fistful as ${connection.personName}`;
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-controls', menu.id);
  button.setAttribute('aria-expanded', 'false');
  button.style.cssText =
    'display: block; padding: 0; border: none; border-radius: 50%; background: none; cursor: pointer;';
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
