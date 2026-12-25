/**
 * Busy Overlay Component
 *
 * A small modal with a spinner and a message, for work that happens between
 * two dialogs (saving a mapping, looking up a start date) so the screen never
 * goes blank while something is still running.
 *
 * Only one is shown at a time: showing it again updates the existing one.
 *
 * @module ui/components/busyOverlay
 */

export interface BusyOverlay {
  /** Replace the message */
  update: (message: string) => void;
  /** Remove the overlay (safe to call more than once) */
  close: () => void;
}

let current: { overlay: HTMLElement; message: HTMLElement } | null = null;

/** Remove the shown overlay, if any. */
function removeCurrent(): void {
  current?.overlay.remove();
  current = null;
}

/**
 * Show a busy overlay.
 *
 * @param message - What is happening, e.g. "Saving the account..."
 * @returns Handle to update or close it
 */
export function showBusyOverlay(message: string): BusyOverlay {
  if (current?.overlay.isConnected) {
    current.message.textContent = message;
  } else {
    removeCurrent();

    const overlay = document.createElement('div');
    overlay.id = 'busy-overlay';
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    overlay.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      background-color: var(--mu-overlay-bg, rgba(0, 0, 0, 0.5));
      display: flex;
      justify-content: center;
      align-items: center;
      z-index: 10000;
    `;

    const modal = document.createElement('div');
    modal.id = 'busy-overlay-modal';
    modal.style.cssText = `
      display: flex;
      align-items: center;
      gap: 14px;
      background: var(--mu-bg-primary, white);
      color: var(--mu-text-primary, #333);
      padding: 20px 26px;
      border-radius: 8px;
      max-width: 420px;
      box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    `;

    const spinner = document.createElement('div');
    spinner.id = 'busy-overlay-spinner';
    spinner.style.cssText = `
      flex: 0 0 auto;
      width: 22px;
      height: 22px;
      box-sizing: border-box;
      border: 3px solid var(--mu-border, #ddd);
      border-top-color: var(--mu-status-processing-text, #1976d2);
      border-radius: 50%;
    `;
    // Web Animations API: no global @keyframes stylesheet to add to the host page.
    if (typeof spinner.animate === 'function') {
      spinner.animate(
        [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
        { duration: 900, iterations: Infinity },
      );
    }

    const text = document.createElement('div');
    text.id = 'busy-overlay-message';
    text.style.cssText = 'font-size: 1em; line-height: 1.4;';
    text.textContent = message;

    modal.appendChild(spinner);
    modal.appendChild(text);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    current = { overlay, message: text };
  }

  const shown = current;
  return {
    update: (next: string) => {
      if (shown && shown.overlay.isConnected) shown.message.textContent = next;
    },
    close: () => {
      if (current === shown) removeCurrent();
      else shown?.overlay.remove();
    },
  };
}

/** Show the overlay while `work` runs, and remove it whether that succeeds or not. */
export async function withBusyOverlay<T>(message: string, work: () => Promise<T>): Promise<T> {
  const busy = showBusyOverlay(message);
  try {
    return await work();
  } finally {
    busy.close();
  }
}

export default { showBusyOverlay, withBusyOverlay };
