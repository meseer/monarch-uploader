/**
 * Async work started from the UI that nothing waits for: event handlers,
 * menu commands, and tasks a dialog starts. A failure that would otherwise be
 * an unhandled rejection nobody sees is logged and shown to the user.
 *
 * @module ui/handleAsync
 */

import { debugLog } from '../core/utils';
import toast from './toast';

/**
 * Let a started task run on. If it fails, log the error and tell the user.
 *
 * @param task - The running task
 * @param failureMessage - What to tell the user if it fails, e.g. "Could not delete the account"
 */
export function runAsync(task: Promise<unknown>, failureMessage: string): void {
  task.catch((error: unknown) => {
    debugLog(`${failureMessage}:`, error);
    toast.show(failureMessage, 'error');
  });
}

/**
 * Wrap an async handler for a caller that ignores what it returns, such as
 * `addEventListener` or `GM_registerMenuCommand`. The handler comes last, so
 * an inline one keeps its indentation.
 *
 * @param failureMessage - What to tell the user if it fails, e.g. "Could not delete the account"
 * @param handler - The async handler
 * @returns A function that starts the handler and returns nothing
 */
export function handleAsync<A extends unknown[]>(
  failureMessage: string,
  handler: (...args: A) => Promise<unknown>,
): (...args: A) => void {
  return (...args: A): void => runAsync(handler(...args), failureMessage);
}
