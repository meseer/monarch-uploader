/**
 * Settings Modal: Fistful
 * The section on the General tab where the user signs in, or sees who is signed in
 */

import { debugLog } from '../../core/utils';
import {
  FistfulUpdateNeededError,
  getFistfulConnection,
  isFistfulEnabled,
  type FistfulConnection,
} from '../../services/fistful';
import { createAccountLine } from './fistfulAccount';
import {
  createButton,
  createPrivacyNote,
  createGoogleButton,
  createPasskeyButton,
  createStatus,
  FISTFUL_LOGO,
  signIn,
  type SignInWay,
} from './fistfulSignIn';
import { createSetupCopySetting } from './setupCopy';
import { FINISH_IN_WINDOW } from './setupDialog';
import { createLine } from './setupHome';
import { createSection } from './settingsModalHelpers';
import { createSyncSharingSetting } from './syncSharing';
import { runAsync } from '../handleAsync';

/** Settings about the same thing, in a box with a title */
function createSettingsGroup(id: string, title: string, ...settings: HTMLElement[]): HTMLElement {
  const group = document.createElement('div');
  group.id = `${id}-group`;
  group.setAttribute('role', 'group');
  group.setAttribute('aria-labelledby', `${id}-title`);
  group.style.marginTop = '20px';
  const heading = document.createElement('h4');
  heading.id = `${id}-title`;
  heading.style.cssText =
    'margin: 0 0 8px 0; font-size: 13px; font-weight: 600; color: var(--mu-text-secondary, #666);';
  heading.textContent = title;
  const box = document.createElement('div');
  box.id = `${id}-settings`;
  box.style.cssText = 'padding: 14px 16px; border: 1px solid var(--mu-border, #e0e0e0); border-radius: 8px;';
  box.append(...settings);
  group.append(heading, box);
  return group;
}

function showSignedIn(body: HTMLElement, connection: FistfulConnection): void {
  body.replaceChildren(
    createAccountLine(connection, () => showSignedOut(body)),
    ...(connection.setupOwner
      ? [createSettingsGroup('fistful-sync', 'Sync', createSetupCopySetting(connection.maySendTransactions))]
      : []),
  );
}

function showSignedOut(body: HTMLElement): void {
  body.replaceChildren(
    createLine(
      createGoogleButton('fistful-sign-in-button', () => start(body, 'google')),
      createPasskeyButton('fistful-passkey-button', () => start(body, 'passkey')),
    ),
  );
}

function showUpdateNeeded(body: HTMLElement): void {
  body.replaceChildren(createStatus('Update Monarch Uploader to use Fistful', 'error'));
}

async function start(body: HTMLElement, way: SignInWay): Promise<void> {
  const wait = new AbortController();
  // Stop asking once the settings are closed or another tab is shown
  const watcher = setInterval(() => {
    if (!body.isConnected) wait.abort();
  }, 1000);
  const showWait = (): void =>
    body.replaceChildren(
      createStatus(FINISH_IN_WINDOW, 'neutral'),
      createButton('fistful-cancel-button', 'Cancel', '#6c757d', () => wait.abort()),
    );
  const result = await signIn(wait.signal, showWait, way);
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
      createStatus("Can't reach Fistful.", 'error'),
      createButton('fistful-retry-button', 'Try again', '#0073b1', () => showWhoIsSignedIn(body)),
    );
  }
}

/** Render the Fistful section. Asks Fistful who is signed in only if somebody signed in here before. */
export function renderFistfulSection(container: HTMLElement): void {
  const section = createSection('Fistful', FISTFUL_LOGO, 'Optional account to sync across devices');
  const body = document.createElement('div');
  body.id = 'settings-fistful-container';
  section.append(
    body,
    createSettingsGroup('fistful-privacy', 'Privacy', createSyncSharingSetting(), createPrivacyNote()),
  );
  container.appendChild(section);
  if (isFistfulEnabled()) runAsync(showWhoIsSignedIn(body), 'Could not tell who is signed in to Fistful');
  else showSignedOut(body);
}
