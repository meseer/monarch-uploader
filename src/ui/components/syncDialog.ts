/**
 * Sync Dialog
 *
 * The one dialog of a sync. It opens with the click, says what is being
 * prepared, and the progress dialog then goes on in the same place. A question
 * on the way (which account, a start date, an offer) takes its place too,
 * instead of opening another window over it.
 *
 * Its top edge never moves, whatever is in it.
 *
 * @module ui/components/syncDialog
 */

const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
const TOP = '10vh';
const FRAME = 'width: 90%; max-width: 700px; max-height: 80vh; box-sizing: border-box; padding: 25px;';

/** What the progress dialog needs, so that it does not grow when it takes over */
const HEIGHT_WITHOUT_ACCOUNTS = 356;
const HEIGHT_PER_ACCOUNT = 78;
/** The list scrolls from here on */
const MOST_ACCOUNTS_SHOWN = 3;

interface Panel {
  overlay: HTMLElement;
  modal: HTMLElement;
}

interface Preparation extends Panel {
  status: HTMLElement;
  /** The overlays of the questions that are open, the last one on top */
  questions: HTMLElement[];
  observer: MutationObserver;
}

let current: Preparation | null = null;

/** The dimmed page, and the dialog on it. Not in the page yet. */
export function createSyncPanel(): Panel {
  const overlay = document.createElement('div');
  overlay.style.cssText = `
    position: fixed; top: 0; left: 0; width: 100%; height: 100%; box-sizing: border-box; padding-top: ${TOP};
    background: var(--mu-overlay-bg, rgba(0,0,0,0.7));
    display: flex; align-items: flex-start; justify-content: center; z-index: 10000;
  `;
  const modal = document.createElement('div');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.tabIndex = -1;
  modal.style.cssText = `
    ${FRAME} background: var(--mu-bg-primary, white); color: var(--mu-text-primary, #333);
    border-radius: 8px; outline: none; overflow-y: auto; display: flex; flex-direction: column;
    font-family: ${FONT};
  `;
  overlay.appendChild(modal);
  return { overlay, modal };
}

/** The title, with room for something small beside it */
export function createSyncTitle(modal: HTMLElement, id: string, title: string): HTMLElement {
  const row = document.createElement('div');
  row.style.cssText =
    'display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 32px; margin-bottom: 15px; flex-shrink: 0;';
  const header = document.createElement('h2');
  header.id = id;
  header.style.cssText = 'margin: 0; font-size: 1.2em;';
  header.textContent = title;
  row.appendChild(header);
  modal.setAttribute('aria-labelledby', id);
  modal.appendChild(row);
  return row;
}

/** @param size - Its width and height, as a CSS length */
export function createSpinner(id = '', size = '22px'): HTMLElement {
  const spinner = document.createElement('div');
  if (id) spinner.id = id;
  spinner.style.cssText = `
    flex: 0 0 auto;
    width: ${size};
    height: ${size};
    box-sizing: border-box;
    border: max(2px, calc(${size} / 8)) solid var(--mu-border, #ddd);
    border-top-color: var(--mu-status-processing-text, #1976d2);
    border-radius: 50%;
  `;
  // Web Animations API: no global @keyframes stylesheet to add to the host page.
  const isStill = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if (!isStill && typeof spinner.animate === 'function') {
    spinner.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], {
      duration: 900,
      iterations: Infinity,
    });
  }
  return spinner;
}

/** Show the last question that is still open, or the dialog itself when there is none */
function showTopmost(shown: Preparation): void {
  const wasAsking = shown.questions.length > 0;
  shown.questions = shown.questions.filter((question) => question.isConnected);
  const top = shown.questions.at(-1);
  shown.modal.style.visibility = top ? 'hidden' : 'visible';
  shown.questions.forEach((question) => {
    question.style.visibility = question === top ? 'visible' : 'hidden';
  });
  if (wasAsking && !top) shown.modal.focus();
}

/**
 * Open the dialog.
 * @param accountCount - How many accounts will probably be in it
 * @returns The way to close it, which does nothing once the progress dialog has taken over
 */
export function openSyncDialog(title: string, accountCount: number): { close: () => void } {
  takeSyncDialog()?.overlay.remove();
  const { overlay, modal } = createSyncPanel();
  overlay.id = 'sync-dialog-overlay';
  modal.id = 'sync-dialog';
  const accounts = Math.min(Math.max(accountCount, 1), MOST_ACCOUNTS_SHOWN);
  modal.style.minHeight = `min(80vh, ${HEIGHT_WITHOUT_ACCOUNTS + accounts * HEIGHT_PER_ACCOUNT}px)`;
  createSyncTitle(modal, 'sync-dialog-title', title);

  const body = document.createElement('div');
  body.id = 'sync-dialog-body';
  body.setAttribute('role', 'status');
  body.setAttribute('aria-live', 'polite');
  body.style.cssText = 'flex: 1; display: flex; align-items: center; justify-content: center; gap: 14px;';
  const status = document.createElement('div');
  status.id = 'sync-dialog-status';
  status.textContent = 'Getting ready';
  body.append(createSpinner('sync-dialog-spinner'), status);
  modal.appendChild(body);

  document.body.appendChild(overlay);
  modal.focus();

  const observer = new MutationObserver(() => {
    if (current) showTopmost(current);
  });
  const shown: Preparation = { overlay, modal, status, questions: [], observer };
  observer.observe(document.body, { childList: true });
  current = shown;
  return {
    close: () => {
      if (current === shown) takeSyncDialog()?.overlay.remove();
    },
  };
}

/**
 * Say what is being prepared
 * @returns Whether the dialog is there to say it
 */
export function showSyncStatus(message: string): boolean {
  if (!current) return false;
  current.status.textContent = message;
  return true;
}

export const isSyncBeingPrepared = (): boolean => current !== null;

/**
 * Put a dialog into the page. While a sync is being prepared, it takes the
 * place of the sync dialog, and gives it back when it is removed.
 * @param overlay - Covers the page, with the dialog as its only child
 */
export function attachDialog(overlay: HTMLElement): void {
  document.body.appendChild(overlay);
  if (!current) return;
  const dialog = overlay.firstElementChild as HTMLElement;
  overlay.style.cssText += `background-color: transparent; align-items: flex-start; box-sizing: border-box; padding: ${TOP} 0 0 0;`;
  dialog.style.cssText += `${FRAME} min-height: ${current.modal.style.minHeight}; overflow-y: auto; box-shadow: none;`;
  current.questions.push(overlay);
  showTopmost(current);
}

/** Hand the dialog over, empty, to whoever goes on in it. Null when none is open. */
export function takeSyncDialog(): Panel | null {
  if (!current) return null;
  const { overlay, modal, observer } = current;
  observer.disconnect();
  current = null;
  modal.replaceChildren();
  modal.style.visibility = 'visible';
  return { overlay, modal };
}
