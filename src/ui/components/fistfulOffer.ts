/**
 * Fistful Offer
 * Offers to sign in with Google when the user syncs. The first sync waits for
 * an answer. Later ones never do: beside the title of the progress dialog they
 * show a small sign-in button, or the picture of who is signed in.
 */

import { debugLog } from '../../core/utils';
import {
  countDevice, finishFirstFistfulOffer, getFistfulConnection, isFirstFistfulOfferDone, isFistfulEnabled,
  type FistfulConnection,
} from '../../services/fistful';
import { addModalKeyboardHandlers } from '../keyboardNavigation';
import toast from '../toast';
import {
  createAccountMenu, createButton, createCountNote, createGoogleButton, createStatus, FISTFUL_LOGO, signInWithGoogle,
} from './fistfulSignIn';

const TITLE = 'Coming soon: your setup on all your devices';
const TEXT = 'Sign in now to be ready for it. Your uploads to Monarch stay as they are.';
const UPDATE_NEEDED = 'Update Monarch Uploader to use Fistful';
const BLUE = '#0073b1';
const GRAY = '#6c757d';
/** How long the first sync waits to hear whether somebody is signed in already */
const CHECK_TIMEOUT_MS = 3000;

/** One under the other, each as wide as the dialog */
function createButtonStack(...buttons: HTMLElement[]): HTMLElement {
  const stack = document.createElement('div');
  stack.style.cssText = 'display: flex; flex-direction: column; align-items: stretch; gap: 8px;';
  stack.append(...buttons);
  return stack;
}

function createDialogStatus(text: string, kind: 'error' | 'neutral'): HTMLElement {
  const status = createStatus(text, kind);
  status.style.margin = '0 0 12px 0';
  return status;
}

// ── Before the first sync ───────────────────────────────────

/** Show the offer, and wait until the user has signed in or skips it */
function askInDialog(): Promise<void> {
  return new Promise((resolve) => {
    let wait = new AbortController();

    const overlay = document.createElement('div');
    overlay.id = 'fistful-first-offer-overlay';
    overlay.style.cssText = 'position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center; background: var(--mu-overlay-bg, rgba(0, 0, 0, 0.7));';
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'fistful-first-offer-title');
    modal.tabIndex = -1;
    modal.style.cssText = 'width: 90%; max-width: 400px; box-sizing: border-box; padding: 25px; border-radius: 8px; outline: none; background: var(--mu-bg-primary, white); color: var(--mu-text-primary, #333); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;';
    const title = document.createElement('h2');
    title.id = 'fistful-first-offer-title';
    title.style.cssText = 'margin: 0; font-size: 1.2em;';
    title.textContent = TITLE;
    title.insertAdjacentHTML('afterbegin', `${FISTFUL_LOGO} `);
    const text = document.createElement('p');
    text.style.cssText = 'margin: 10px 0 18px 0; line-height: 1.5;';
    text.textContent = TEXT;
    const body = document.createElement('div');
    modal.append(title, text, body, createCountNote());
    overlay.appendChild(modal);

    function finish(): void {
      wait.abort();
      overlay.remove();
      resolve();
    }
    // Goes away together with the overlay
    addModalKeyboardHandlers(overlay, finish);
    function createSkip(label = 'Skip'): HTMLElement {
      const skip = createButton('fistful-first-offer-skip', label, 'transparent', finish);
      skip.style.color = 'inherit';
      return skip;
    }

    function showChoice(): void {
      body.replaceChildren(createButtonStack(createGoogleButton('fistful-first-offer-sign-in', signIn), createSkip()));
    }

    async function signIn(): Promise<void> {
      // Pressed again, the window opens anew and only the newest wait counts
      wait.abort();
      wait = new AbortController();
      const { signal } = wait;
      const result = await signInWithGoogle(signal, () => body.replaceChildren(
        createDialogStatus('Finish signing in in the window that opened. Your sync starts after that', 'neutral'),
        createButtonStack(createButton('fistful-first-offer-again', 'Open the window again', BLUE, signIn), createSkip()),
      ));
      if (signal.aborted) return;
      if (result.outcome === 'signedIn') finish();
      else if (result.outcome === 'updateNeeded') body.replaceChildren(createDialogStatus(UPDATE_NEEDED, 'error'), createButtonStack(createSkip('Continue')));
      else showChoice();
    }

    showChoice();
    document.body.appendChild(overlay);
    modal.focus();
  });
}

/** Whether somebody is signed in already. Without an answer in time, the sync goes on as if so. */
async function isSignedInAlready(): Promise<boolean> {
  if (!isFistfulEnabled()) return false;
  const tooLate = new Promise<true>((resolve) => { setTimeout(() => resolve(true), CHECK_TIMEOUT_MS); });
  const answer = getFistfulConnection().then((connection) => connection !== null, () => true);
  return Promise.race([answer, tooLate]);
}

/**
 * On the first sync, offer to sign in and wait for the answer: signing in, or
 * Skip. No error in here reaches the sync.
 * @returns Whether the user was asked just now
 */
export async function offerFistfulBeforeFirstSync(): Promise<boolean> {
  try {
    if (isFirstFistfulOfferDone() || await isSignedInAlready()) return false;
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
  const result = await signInWithGoogle(wait.signal, () => {
    const cancel = createButton('fistful-offer-cancel', 'Cancel sign-in', GRAY, () => wait.abort());
    cancel.style.padding = '6px 12px';
    corner.replaceChildren(cancel);
  });

  if (result.outcome === 'signedIn') {
    showAccount(corner, result.connection);
    toast.show(`Signed in as ${result.connection.personName}`, 'info');
  } else {
    showOffer(corner);
    if (result.outcome === 'updateNeeded') toast.show(UPDATE_NEEDED, 'error');
  }
}

/**
 * Show who is signed in, or offer to sign in, and count this device if nobody is
 * signed in.
 * Returns at once, and no error in here reaches the sync.
 * @param place - Puts it where the user sees it
 * @param askedJustNow - The user has just skipped the offer, so only show who is signed in
 */
export async function showFistfulDuringSync(place: (corner: HTMLElement) => void, askedJustNow: boolean): Promise<void> {
  try {
    let connection: FistfulConnection | null = null;
    // Somebody was signed in here before. That can have ended on fistful.app since
    if (isFistfulEnabled()) connection = await getFistfulConnection();
    // Not awaited, and only once the user could read about it in the first offer
    if (connection || isFirstFistfulOfferDone()) countDevice(connection !== null);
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
