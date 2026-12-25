/**
 * Fistful Offer
 * A card in the progress dialog that offers to sign in with Google while the
 * sync runs. The sync never waits for it.
 */

import { debugLog } from '../../core/utils';
import {
  getFistfulConnection, isFistfulEnabled, isFistfulOfferSnoozed, snoozeFistfulOffer,
} from '../../services/fistful';
import toast from '../toast';
import {
  createButton, createPrivacyLink, createStatus, FISTFUL_LOGO, signInWithGoogle,
} from './fistfulSignIn';

function createText(tag: 'div' | 'p', text: string, style: string): HTMLElement {
  const element = document.createElement(tag);
  element.textContent = text;
  element.style.cssText = style;
  return element;
}

/** Show what happens now in place of the offer */
function showState(card: HTMLElement, text: string, kind: 'success' | 'error' | 'neutral', button?: HTMLElement): void {
  const status = createStatus(text, kind);
  status.style.margin = button ? '0 0 12px 0' : '0';
  card.replaceChildren(status, ...(button ? [button] : []));
}

function showOffer(card: HTMLElement): void {
  const title = createText('div', 'Coming soon: your setup on all your devices', 'font-weight: 600;');
  title.insertAdjacentHTML('afterbegin', `${FISTFUL_LOGO} `);

  const privacyLink = createPrivacyLink('fistful-offer-privacy-link');
  privacyLink.style.fontSize = '13px';
  const buttons = document.createElement('div');
  buttons.style.cssText = 'display: flex; flex-wrap: wrap; align-items: center; gap: 10px;';
  buttons.append(
    createButton('fistful-offer-sign-in', 'Sign in with Google', '#0073b1', () => signIn(card)),
    createButton('fistful-offer-not-now', 'Not now', '#6c757d', () => {
      snoozeFistfulOffer();
      card.remove();
    }),
    privacyLink,
  );

  card.replaceChildren(
    title,
    createText('p', 'Sign in now to be ready for it. fistful.app will save your account mappings and settings, and bring them back on a new device. Your uploads to Monarch stay as they are.', 'margin: 8px 0 12px 0; font-size: 0.9em; line-height: 1.4;'),
    buttons,
  );
}

async function signIn(card: HTMLElement): Promise<void> {
  const wait = new AbortController();
  const result = await signInWithGoogle(wait.signal, () => showState(
    card, 'Finish signing in in the window that opened. Your sync goes on', 'neutral',
    createButton('fistful-offer-cancel', 'Cancel', '#6c757d', () => wait.abort()),
  ));

  if (result.outcome === 'notSignedIn') {
    showOffer(card);
    return;
  }
  const [message, kind] = result.outcome === 'signedIn'
    ? [`Signed in as ${result.connection.personName}`, 'success'] as const
    : ['Update Monarch Uploader to use Fistful', 'error'] as const;
  showState(card, message, kind);
  // The dialog can be closed before the user has finished signing in
  if (!card.isConnected) toast.show(message, kind === 'error' ? 'error' : 'info');
}

/**
 * Offer to sign in, unless somebody is signed in or said "Not now" lately.
 * Returns at once, and no error in here reaches the sync.
 * @param place - Puts the card where the user sees it
 */
export async function offerFistful(place: (card: HTMLElement) => void): Promise<void> {
  try {
    if (isFistfulOfferSnoozed()) return;
    // Somebody was signed in here before. That can have ended on fistful.app since
    if (isFistfulEnabled() && await getFistfulConnection() !== null) return;
    const card = document.createElement('div');
    card.id = 'fistful-offer';
    card.style.cssText = 'flex-shrink: 0; padding: 14px; margin-bottom: 15px; border: 1px solid var(--mu-border, #e0e0e0); border-radius: 6px; background: var(--mu-bg-secondary, #f8f9fa);';
    showOffer(card);
    place(card);
  } catch (error) {
    debugLog('Could not offer Fistful:', error);
  }
}
