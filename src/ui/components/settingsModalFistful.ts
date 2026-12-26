/**
 * Settings Modal: Fistful
 * The section on the General tab where the user signs in, or sees who is signed in
 */

import { debugLog } from '../../core/utils';
import {
  disconnectFistful, FistfulUpdateNeededError, getFistfulConnection, isFistfulEnabled, type FistfulConnection,
} from '../../services/fistful';
import toast from '../toast';
import {
  createAccount, createButton, createCountNote, createGoogleButton, createPrivacyLink, createStatus, FISTFUL_LOGO, signInWithGoogle,
} from './fistfulSignIn';
import { createSection } from './settingsModalHelpers';

function createPrivacyNote(): HTMLElement {
  const note = document.createElement('p');
  note.style.cssText = 'font-size: 13px; color: var(--mu-text-secondary, #666); margin: 10px 0 0 0; line-height: 1.4;';
  note.appendChild(createPrivacyLink('fistful-privacy-link'));
  return note;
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
  const account = createAccount(connection);
  account.style.margin = '15px 0';
  body.replaceChildren(account, button);
}

function showSignedOut(body: HTMLElement): void {
  body.replaceChildren(createGoogleButton('fistful-sign-in-button', () => signIn(body)), createCountNote(), createPrivacyNote());
}

function showUpdateNeeded(body: HTMLElement): void {
  body.replaceChildren(createStatus('Update Monarch Uploader to use Fistful', 'error'));
}

async function signIn(body: HTMLElement): Promise<void> {
  const wait = new AbortController();
  // Stop asking once the settings are closed or another tab is shown
  const watcher = setInterval(() => { if (!body.isConnected) wait.abort(); }, 1000);
  const result = await signInWithGoogle(wait.signal, () => body.replaceChildren(
    createStatus('Finish signing in in the window that opened', 'neutral'),
    createButton('fistful-cancel-button', 'Cancel', '#6c757d', () => wait.abort()),
  ));
  clearInterval(watcher);

  if (result.outcome === 'signedIn') showSignedIn(body, result.connection);
  else if (result.outcome === 'updateNeeded') showUpdateNeeded(body);
  else showSignedOut(body);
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
  const section = createSection('Fistful', FISTFUL_LOGO, 'Optional. Your uploads to Monarch stay as they are');
  const body = document.createElement('div');
  body.id = 'settings-fistful-container';
  section.appendChild(body);
  container.appendChild(section);
  if (isFistfulEnabled()) showWhoIsSignedIn(body);
  else showSignedOut(body);
}
