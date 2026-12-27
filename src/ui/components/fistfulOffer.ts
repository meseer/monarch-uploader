/**
 * Fistful Offer
 * Offers to sign in when the user syncs, with Google or a passkey. The first sync waits for
 * an answer. Later ones never do: beside the title of the progress dialog they
 * show a small sign-in button, or the picture of who is signed in.
 */

import { debugLog } from '../../core/utils';
import {
  countDevice,
  finishFirstFistfulOffer,
  getFistfulConnection,
  isFirstFistfulOfferDone,
  isFistfulEnabled,
  type FistfulConnection,
} from '../../services/fistful';
import { hasSetupKey, turnOnSetupCopy } from '../../services/setup/setupSession';
import toast from '../toast';
import { createDialogStatus, showOfferDialog } from './offerDialog';
import { createAccountMenu } from './fistfulAccount';
import {
  createButton,
  createCountNote,
  createGoogleButton,
  createPasskeyButton,
  signIn,
  type SignInWay,
} from './fistfulSignIn';
import { FINISH_IN_WINDOW, GETTING_SETUP } from './setupDialog';

// Before the sign-in, nobody knows whether Fistful keeps this person's setup already
const TITLE = 'Your setup on all your devices';
const TEXT =
  'Once you sign in, Fistful can save your settings, accounts and mappings for your other browsers. This is being switched on step by step. Your uploads to Monarch stay as they are.';
const UPDATE_NEEDED = 'Update Monarch Uploader to use Fistful';
const BLUE = '#0073b1';
const GRAY = '#6c757d';
/** How long the first sync waits to hear whether somebody is signed in already */
const CHECK_TIMEOUT_MS = 3000;

// ── Before the first sync ───────────────────────────────────

/** Show the offer, and wait until the user has signed in or skips it */
function askInDialog(): Promise<void> {
  return showOfferDialog(
    { id: 'fistful-first-offer', title: TITLE, text: TEXT, footer: createCountNote() },
    ({ show, createSkip, finish, nextWait }) => {
      function showChoice(): void {
        show(
          createGoogleButton('fistful-first-offer-sign-in', () => start('google')),
          createPasskeyButton('fistful-first-offer-passkey', () => start('passkey')),
          createSkip(),
        );
      }

      async function start(way: SignInWay): Promise<void> {
        const signal = nextWait();
        const showWait = (): void =>
          show(
            createDialogStatus(`${FINISH_IN_WINDOW}. Your sync starts after that`, 'neutral'),
            createButton('fistful-first-offer-again', 'Open the window again', BLUE, () => start(way)),
            createSkip(),
          );
        const result = await signIn(signal, showWait, way);
        if (signal.aborted) return;
        if (result.outcome === 'signedIn') {
          if (hasSetupKey()) {
            show(createDialogStatus(GETTING_SETUP, 'neutral'));
            // Anything but 'on' has its own question, which comes next (setupCopy.ts)
            await turnOnSetupCopy();
          }
          finish();
        } else if (result.outcome === 'updateNeeded') {
          show(createDialogStatus(UPDATE_NEEDED, 'error'), createSkip('Continue'));
        } else showChoice();
      }

      showChoice();
    },
  );
}

/** Whether somebody is signed in already. Without an answer in time, the sync goes on as if so. */
async function isSignedInAlready(): Promise<boolean> {
  if (!isFistfulEnabled()) return false;
  const tooLate = new Promise<true>((resolve) => {
    setTimeout(() => resolve(true), CHECK_TIMEOUT_MS);
  });
  const answer = getFistfulConnection().then(
    (connection) => connection !== null,
    () => true,
  );
  return Promise.race([answer, tooLate]);
}

/**
 * On the first sync, offer to sign in and wait for the answer: signing in, or
 * Skip. No error in here reaches the sync.
 * @returns Whether the user was asked just now
 */
export async function offerFistfulBeforeFirstSync(): Promise<boolean> {
  try {
    if (isFirstFistfulOfferDone() || (await isSignedInAlready())) return false;
    await askInDialog();
    finishFirstFistfulOffer();
    return true;
  } catch (error) {
    debugLog('Could not offer Fistful before the sync:', error);
    return false;
  }
}

// ── While a sync runs ───────────────────────────────────────

function showOffer(corner: HTMLElement): void {
  const button = createGoogleButton('fistful-offer-sign-in', () => signInFromCorner(corner), true);
  button.title = TITLE;
  corner.replaceChildren(button);
}

function showAccount(corner: HTMLElement, connection: FistfulConnection): void {
  corner.replaceChildren(createAccountMenu(connection, () => showOffer(corner)));
}

async function signInFromCorner(corner: HTMLElement): Promise<void> {
  const wait = new AbortController();
  const showCancel = (): void => {
    const cancel = createButton('fistful-offer-cancel', 'Cancel sign-in', GRAY, () => wait.abort());
    cancel.style.padding = '6px 12px';
    corner.replaceChildren(cancel);
  };
  // This sync runs already, so the setup is for the next one
  const result = await signIn(wait.signal, showCancel, 'later');

  if (result.outcome === 'signedIn') {
    showAccount(corner, result.connection);
    toast.show(`Signed in as ${result.connection.personName}`, 'info');
  } else {
    showOffer(corner);
    if (result.outcome === 'updateNeeded') toast.show(UPDATE_NEEDED, 'error');
  }
}

/**
 * Show who is signed in, or offer to sign in, and count this device.
 * Returns at once, and no error in here reaches the sync.
 * @param place - Puts it where the user sees it
 * @param askedJustNow - The user has just skipped the offer, so only show who is signed in
 */
export async function showFistfulDuringSync(
  place: (corner: HTMLElement) => void,
  askedJustNow: boolean,
): Promise<void> {
  try {
    let connection: FistfulConnection | null = null;
    // Somebody was signed in here before. That can have ended on fistful.app since
    if (isFistfulEnabled()) connection = await getFistfulConnection();
    // Not awaited, and only once the user could read about it in the first offer
    if (connection || isFirstFistfulOfferDone()) void countDevice(connection !== null);
    if (!connection && askedJustNow) return;
    const corner = document.createElement('div');
    corner.id = 'fistful-offer';
    corner.style.flexShrink = '0';
    if (connection) showAccount(corner, connection);
    else showOffer(corner);
    place(corner);
  } catch (error) {
    debugLog('Could not show Fistful during the sync:', error);
  }
}
