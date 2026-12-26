/**
 * Offer Dialog
 * A question about Fistful that a sync waits for. It can always be skipped.
 */

import { addModalKeyboardHandlers } from '../keyboardNavigation';
import { createButton, createStatus, FISTFUL_LOGO } from './fistfulSignIn';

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
 */
export function showOfferDialog(
  {
    id, title, text, footer,
  }: { id: string; title: string; text: string; footer?: HTMLElement },
  start: (dialog: OfferDialog) => void,
): Promise<void> {
  return new Promise((resolve) => {
    let wait = new AbortController();

    const overlay = document.createElement('div');
    overlay.id = `${id}-overlay`;
    overlay.style.cssText = 'position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center; background: var(--mu-overlay-bg, rgba(0, 0, 0, 0.7));';
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', `${id}-title`);
    modal.tabIndex = -1;
    modal.style.cssText = 'width: 90%; max-width: 400px; box-sizing: border-box; padding: 25px; border-radius: 8px; outline: none; background: var(--mu-bg-primary, white); color: var(--mu-text-primary, #333); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;';
    const heading = document.createElement('h2');
    heading.id = `${id}-title`;
    heading.style.cssText = 'margin: 0; font-size: 1.2em;';
    heading.textContent = title;
    heading.insertAdjacentHTML('afterbegin', `${FISTFUL_LOGO} `);
    const description = document.createElement('p');
    description.style.cssText = 'margin: 10px 0 18px 0; line-height: 1.5;';
    description.textContent = text;
    const body = document.createElement('div');
    body.style.cssText = 'display: flex; flex-direction: column; align-items: stretch; gap: 8px;';
    modal.append(heading, description, body, ...(footer ? [footer] : []));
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
      createSkip: (label = 'Skip') => {
        const skip = createButton(`${id}-skip`, label, 'transparent', finish);
        skip.style.color = 'inherit';
        return skip;
      },
      finish,
      nextWait: () => {
        wait.abort();
        wait = new AbortController();
        return wait.signal;
      },
    });
    document.body.appendChild(overlay);
    modal.focus();
  });
}
