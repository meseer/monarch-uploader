/**
 * Setup Dialog
 * The window that gives this page the key, and the dialog that waits for the
 * setup from Fistful before a sync or the settings
 */

import { newHandoverCode } from '../../services/setup/setupLock';
import { waitForSetupKey, type Loaded, type SyncQuestion } from '../../services/setup/setupSession';
import toast from '../toast';
import { closeWindow, createButton, createPlainButton, openConnectWindow } from './fistfulSignIn';
import { createDialogStatus, showOfferDialog } from './offerDialog';
import { runAsync } from '../handleAsync';

export const FINISH_IN_WINDOW = 'Finish in the window that opened';
export const GETTING_SETUP = 'Getting your setup';
export const OTHER_HOUSEHOLD =
  'None of the accounts in your setup are in this Monarch. Is another household signed in there?';
const POPUP_BLOCKED = 'Popup blocked. Please allow popups for this site and try again.';
const OTHER_PERSON = 'Somebody else is signed in to Fistful in this browser. Sign in there as yourself first';
const QUESTIONS: Record<SyncQuestion, string> = {
  otherHousehold: OTHER_HOUSEHOLD,
  newKey:
    'Your setup has a new key, so the record of what was uploaded is gone. This sync could send some transactions to Monarch again',
};
const BLUE = '#0073b1';

/**
 * Open the window, and wait for the key. Must run inside the click, or the browser blocks the window.
 * @returns Whether the key came
 */
export async function getKeyFromWindow(signal: AbortSignal): Promise<boolean> {
  const code = newHandoverCode();
  const keyWindow = openConnectWindow(code);
  if (!keyWindow) {
    toast.show(POPUP_BLOCKED, 'error', 5000);
    return false;
  }
  const hasCome = await waitForSetupKey(code, signal);
  if (hasCome) closeWindow(keyWindow);
  return hasCome;
}

export interface SetupWait {
  /** Starts the ids of what is in the dialog */
  id: string;
  title: string;
  text: string;
  finishInWindow: string;
  outOfReach: string;
  cancel: string;
  load: (accepted?: SyncQuestion) => Promise<Loaded | SyncQuestion>;
  /** Another way on, for when the setup does not come */
  createWayOut?: (dialog: {
    show: (...elements: HTMLElement[]) => void;
    goOn: () => void;
    back: () => void;
    createCancel: () => HTMLElement;
  }) => HTMLElement;
}

/**
 * Wait until this page has the setup
 * @param start - Where it stands, or the key that a click has asked for already
 * @returns Whether to go on. Not when the user cancelled.
 */
export async function waitForSetup(
  { id, title, text, finishInWindow, outOfReach, cancel, load, createWayOut }: SetupWait,
  start: Exclude<Loaded | SyncQuestion, 'ready'> | Promise<boolean>,
): Promise<boolean> {
  let mayGoOn = false;
  await showOfferDialog({ id, title, text }, ({ show, createSkip, finish, nextWait }) => {
    let state: Loaded | SyncQuestion = 'locked';
    const createCancel = (): HTMLElement => createSkip(cancel);
    const goOn = (): void => {
      mayGoOn = true;
      finish();
    };
    const wayOut = (): HTMLElement[] =>
      createWayOut ? [createWayOut({ show, goOn, back: showState, createCancel })] : [];

    async function loadNow(accepted?: SyncQuestion): Promise<void> {
      const signal = nextWait();
      show(createDialogStatus(GETTING_SETUP, 'neutral'), createCancel());
      state = await load(accepted);
      if (!signal.aborted) showState();
    }

    function showState(): void {
      if (state === 'ready') {
        goOn();
      } else if (state === 'locked') {
        show(createButton(`${id}-unlock`, 'Unlock', BLUE, unlock), ...wayOut(), createCancel());
      } else if (state === 'otherHousehold' || state === 'newKey') {
        const question = state;
        show(
          createDialogStatus(QUESTIONS[question], 'error'),
          createButton(`${id}-skip`, cancel, BLUE, finish),
          createPlainButton(`${id}-anyway`, 'Sync anyway', () => loadNow(question)),
        );
      } else {
        show(
          createDialogStatus(state === 'otherPerson' ? OTHER_PERSON : outOfReach, 'error'),
          createButton(`${id}-retry`, 'Try again', BLUE, () => loadNow()),
          ...wayOut(),
          createCancel(),
        );
      }
    }

    async function waitFor(key: Promise<boolean>, signal: AbortSignal): Promise<void> {
      show(
        createDialogStatus(finishInWindow, 'neutral'),
        createButton(`${id}-again`, 'Open the window again', BLUE, unlock),
        createCancel(),
      );
      const hasCome = await key;
      if (signal.aborted) return;
      if (hasCome) {
        await loadNow();
      } else {
        state = 'locked';
        showState();
      }
    }

    function unlock(): void {
      const signal = nextWait();
      runAsync(waitFor(getKeyFromWindow(signal), signal), 'Could not unlock the setup');
    }

    if (typeof start === 'string') {
      state = start;
      showState();
    } else {
      runAsync(waitFor(start, nextWait()), 'Could not unlock the setup');
    }
  });
  return mayGoOn;
}
