/**
 * Fistful Offer
 * Offers to sign in with Google when the user syncs. The first sync waits for
 * an answer. Later ones never do: they show one line in the progress dialog,
 * with the same button or with who is signed in.
 */

import { debugLog } from '../../core/utils';
import {
  countDevice, finishFirstFistfulOffer, getFistfulConnection, isFirstFistfulOfferDone, isFistfulEnabled,
  type FistfulConnection,
} from '../../services/fistful';
import { addModalKeyboardHandlers } from '../keyboardNavigation';
import toast from '../toast';
import {
  createAccount, createButton, createCountNote, createGoogleButton, createPrivacyLink, createStatus, FISTFUL_LOGO, signInWithGoogle,
} from './fistfulSignIn';

const TITLE = 'Coming soon: your setup on all your devices';
const TEXT = 'Sign in now to be ready for it. fistful.app will save your account mappings and settings, and bring them back on a new device. Your uploads to Monarch stay as they are.';
const UPDATE_NEEDED = 'Update Monarch Uploader to use Fistful';
const BLUE = '#0073b1';
const GRAY = '#6c757d';
/** How long the first sync waits to hear whether somebody is signed in already */
const CHECK_TIMEOUT_MS = 3000;

function createText(tag: 'div' | 'h2' | 'p', text: string, style: string): HTMLElement {
  const element = document.createElement(tag);
  element.textContent = text;
  element.style.cssText = style;
  return element;
}

function createTitle(tag: 'div' | 'h2', style: string): HTMLElement {
  const title = createText(tag, TITLE, style);
  title.insertAdjacentHTML('afterbegin', `${FISTFUL_LOGO} `);
  return title;
}

function createButtonRow(...content: HTMLElement[]): HTMLElement {
  const row = document.createElement('div');
  row.style.cssText = 'display: flex; flex-wrap: wrap; align-items: center; gap: 10px;';
  row.append(...content);
  return row;
}

function createSmallPrivacyLink(id: string): HTMLElement {
  const link = createPrivacyLink(id);
  link.style.fontSize = '13px';
  return link;
}

function createPlainStatus(text: string, kind: 'error' | 'neutral', margin: string): HTMLElement {
  const status = createStatus(text, kind);
  status.style.margin = margin;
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
    modal.style.cssText = 'width: 90%; max-width: 480px; padding: 25px; border-radius: 8px; outline: none; background: var(--mu-bg-primary, white); color: var(--mu-text-primary, #333); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;';
    const title = createTitle('h2', 'margin: 0; font-size: 1.2em;');
    title.id = 'fistful-first-offer-title';
    const body = document.createElement('div');
    modal.append(title, createText('p', TEXT, 'margin: 12px 0 20px 0; line-height: 1.5;'), body, createCountNote());
    overlay.appendChild(modal);

    function finish(): void {
      wait.abort();
      overlay.remove();
      resolve();
    }
    // Goes away together with the overlay
    addModalKeyboardHandlers(overlay, finish);
    const createSkip = (text = 'Skip'): HTMLElement => createButton('fistful-first-offer-skip', text, GRAY, finish);

    function showChoice(): void {
      body.replaceChildren(createButtonRow(
        createGoogleButton('fistful-first-offer-sign-in', signIn),
        createSkip(),
        createSmallPrivacyLink('fistful-first-offer-privacy-link'),
      ));
    }

    async function signIn(): Promise<void> {
      // Pressed again, the window opens anew and only the newest wait counts
      wait.abort();
      wait = new AbortController();
      const { signal } = wait;
      const result = await signInWithGoogle(signal, () => body.replaceChildren(
        createPlainStatus('Finish signing in in the window that opened. Your sync starts after that', 'neutral', '0 0 15px 0'),
        createButtonRow(createButton('fistful-first-offer-again', 'Open the window again', BLUE, signIn), createSkip()),
      ));
      if (signal.aborted) return;
      if (result.outcome === 'signedIn') finish();
      else if (result.outcome === 'updateNeeded') body.replaceChildren(createPlainStatus(UPDATE_NEEDED, 'error', '0 0 15px 0'), createButtonRow(createSkip('Continue')));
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

/** One line: the text on the left, the button on the right */
function showLine(card: HTMLElement, text: HTMLElement, button: HTMLElement): void {
  const line = document.createElement('div');
  line.style.cssText = 'display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px;';
  line.append(text, button);
  card.replaceChildren(line);
}

function showOffer(card: HTMLElement): void {
  showLine(card, createTitle('div', 'font-weight: 500;'), createGoogleButton('fistful-offer-sign-in', () => signInFromCard(card)));
}

async function signInFromCard(card: HTMLElement): Promise<void> {
  const wait = new AbortController();
  const result = await signInWithGoogle(wait.signal, () => {
    const status = createText('div', 'Finish signing in in the window that opened', 'font-weight: 500;');
    status.id = 'fistful-status';
    status.setAttribute('role', 'status');
    showLine(card, status, createButton('fistful-offer-cancel', 'Cancel', GRAY, () => wait.abort()));
  });

  if (result.outcome === 'notSignedIn') {
    showOffer(card);
    return;
  }
  const isSignedIn = result.outcome === 'signedIn';
  card.replaceChildren(isSignedIn ? createAccount(result.connection) : createPlainStatus(UPDATE_NEEDED, 'error', '0'));
  // The dialog can be closed before the user has finished signing in
  if (!card.isConnected) toast.show(isSignedIn ? `Signed in as ${result.connection.personName}` : UPDATE_NEEDED, isSignedIn ? 'info' : 'error');
}

/**
 * Show who is signed in, or offer to sign in, and count this device if nobody is
 * signed in.
 * Returns at once, and no error in here reaches the sync.
 * @param place - Puts the card where the user sees it
 * @param askedJustNow - The user has just skipped the offer, so only show who is signed in
 */
export async function showFistfulDuringSync(place: (card: HTMLElement) => void, askedJustNow: boolean): Promise<void> {
  try {
    let connection: FistfulConnection | null = null;
    // Somebody was signed in here before. That can have ended on fistful.app since
    if (isFistfulEnabled()) connection = await getFistfulConnection();
    // Not awaited, and only once the user could read about it in the first offer
    if (connection || isFirstFistfulOfferDone()) countDevice(connection !== null);
    if (!connection && askedJustNow) return;
    const card = document.createElement('div');
    card.id = 'fistful-offer';
    card.style.cssText = 'flex-shrink: 0; padding: 8px 14px; margin-bottom: 15px; border: 1px solid var(--mu-border, #e0e0e0); border-radius: 6px; background: var(--mu-bg-secondary, #f8f9fa);';
    if (connection) card.replaceChildren(createAccount(connection));
    else showOffer(card);
    place(card);
  } catch (error) {
    debugLog('Could not show Fistful during the sync:', error);
  }
}
