/**
 * Offer Dialog
 * A question about Fistful that a sync waits for. It can always be skipped.
 */

import { addModalKeyboardHandlers } from '../keyboardNavigation';
import { createPlainButton, createStatus, FISTFUL_LOGO } from './fistfulSignIn';
import { attachDialog, isSyncBeingPrepared } from './syncDialog';

export function createDialogStatus(text: string, kind: 'error' | 'neutral'): HTMLElement {
  const status = createStatus(text, kind);
  status.style.margin = '0 0 4px 0';
  return status;
}

interface OfferDialog {
  /** What the user can read and press now, one under the other */
  show(...elements: HTMLElement[]): void;
  createSkip(label?: string): HTMLElement;
  finish(): void;
  /** For the next try. The one before it stops, and so does this one when the dialog closes. */
  nextWait(): AbortSignal;
}

/**
 * Show the dialog, and wait until it is finished or skipped
 * @param id - Starts the ids of what is in it
 * @param logo - Before the title, as SVG
 */
export function showOfferDialog(
  {
    id,
    title,
    text,
    footer,
    logo = FISTFUL_LOGO,
  }: { id: string; title: string; text: string; footer?: HTMLElement; logo?: string },
  start: (dialog: OfferDialog) => void,
): Promise<void> {
  return new Promise((resolve) => {
    let wait = new AbortController();

    const overlay = document.createElement('div');
    overlay.id = `${id}-overlay`;
    overlay.style.cssText =
      'position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center; background: var(--mu-overlay-bg, rgba(0, 0, 0, 0.7));';
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', `${id}-title`);
    modal.tabIndex = -1;
    modal.style.cssText =
      'display: flex; width: 90%; max-width: 400px; box-sizing: border-box; padding: 25px; border-radius: 8px; outline: none; background: var(--mu-bg-primary, white); color: var(--mu-text-primary, #333); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;';
    const heading = document.createElement('h2');
    heading.id = `${id}-title`;
    heading.style.cssText = 'margin: 0; font-size: 1.2em;';
    heading.textContent = title;
    if (logo) heading.insertAdjacentHTML('afterbegin', `${logo} `);
    const description = document.createElement('p');
    description.style.cssText = 'margin: 10px 0 18px 0; line-height: 1.5;';
    description.textContent = text;
    const body = document.createElement('div');
    body.style.cssText = 'display: flex; flex-direction: column; align-items: stretch; gap: 8px;';
    // The dialog of a sync is larger than this, so it goes in the middle there
    const content = document.createElement('div');
    content.style.cssText = 'width: 100%; max-width: 350px; margin: auto; min-width: 0;';
    if (isSyncBeingPrepared()) {
      [heading, description, footer].forEach((element) => element?.style.setProperty('text-align', 'center'));
    }
    content.append(heading, description, body, ...(footer ? [footer] : []));
    modal.append(content);
    overlay.appendChild(modal);

    function finish(): void {
      wait.abort();
      overlay.remove();
      resolve();
    }
    // Goes away together with the overlay
    addModalKeyboardHandlers(overlay, finish);

    start({
      show: (...elements) => body.replaceChildren(...elements),
      createSkip: (label = 'Skip') => createPlainButton(`${id}-skip`, label, finish),
      finish,
      nextWait: () => {
        wait.abort();
        wait = new AbortController();
        return wait.signal;
      },
    });
    attachDialog(overlay);
    modal.focus();
  });
}
