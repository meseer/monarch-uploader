/**
 * Setup Copy
 * Where the user turns on that Fistful keeps the setup, and the window that
 * gives this page the key
 */

import { STORAGE } from '../../core/config';
import { browserStorage } from '../../core/storageAdapter';
import { debugLog } from '../../core/utils';
import { getFistfulConnection, isFistfulEnabled } from '../../services/fistful';
import { getSetupCopyState, isSetupCopyOn, isSetupOnFistful } from '../../services/setup/setupCopy';
import { removeSetupOnceSaved } from '../../services/setup/setupHome';
import { readAccountContents } from '../../services/setup/setupParts';
import {
  dropSetupKey,
  hasSetupKey,
  loadSetupForSync,
  needsSetupKey,
  saveSetup,
  turnOffSetupCopy,
  turnOnSetupCopy,
  type TurnedOn,
} from '../../services/setup/setupSession';
import { createButton, createPlainButton, createStatus } from './fistfulSignIn';
import { runAsync } from '../handleAsync';
import { createDialogStatus, showOfferDialog } from './offerDialog';
import {
  FINISH_IN_WINDOW,
  GETTING_SETUP,
  getKeyFromWindow,
  OTHER_HOUSEHOLD,
  waitForSetup,
  type SetupWait,
} from './setupDialog';
import { askWhoseChoices } from './setupDifferences';
import { createLine, createSwitchLine, leaveSetupCopy } from './setupHome';
import { createUploadsSetting } from './fistfulUploads';
import { isMonarchConnected, signInToMonarch } from './monarchLoginLink';
import { showSyncStatus } from './syncDialog';

const TITLE = 'Settings sync';
const TEXT = 'Settings, accounts and category mappings. Account details are encrypted on your device.';
const JOIN_TEXT = 'Sign in to use the settings, accounts and category mappings from your other browser.';
const NOT_SAVED = 'Sync failed. Try again later.';
const NO_MONARCH = 'Sign in to Monarch to continue.';
const MONARCH_OUT_OF_REACH = "Can't reach Monarch. Try again later.";
const PROBLEMS: Record<string, string> = { failed: NOT_SAVED, noMonarch: MONARCH_OUT_OF_REACH };
const describeProblem = (outcome: TurnedOn | 'stopped'): string | undefined =>
  typeof outcome === 'object' ? outcome.problem : PROBLEMS[outcome];
const BLUE = '#0073b1';
const GRAY = '#6c757d';
/** How long a sync waits to hear whether there is something to ask */
const CHECK_TIMEOUT_MS = 3000;

/** The whole of turning it on. Must run inside the click. */
async function turnOn(signal: AbortSignal): Promise<TurnedOn | 'stopped'> {
  const hasCome = await getKeyFromWindow(signal);
  return hasCome && !signal.aborted ? turnOnSetupCopy() : 'stopped';
}

// ── Before a sync ───────────────────────────────────────────

/**
 * Whether there is a setup to get or to save, or null when there is nothing to ask.
 * A browser with no accounts is asked again if there is one to get: its storage may
 * have lost that the setup was on Fistful, and a sync would upload everything again.
 */
async function findOffer(): Promise<'join' | 'save' | null> {
  if (!isFistfulEnabled() || isSetupCopyOn()) return null;
  const isAnswered = browserStorage.get(STORAGE.FISTFUL_SETUP_OFFER_DONE, false) === true;
  if (isAnswered && readAccountContents().length > 0) return null;
  const tooLate = new Promise<null>((resolve) => {
    setTimeout(() => resolve(null), CHECK_TIMEOUT_MS);
  });
  const find = async (): Promise<'join' | 'save' | null> => {
    const connection = await getFistfulConnection();
    if (!connection?.setupOwner) return null;
    if (await isSetupOnFistful()) return 'join';
    return isAnswered ? null : 'save';
  };
  return Promise.race([find().catch(() => null), tooLate]);
}

/**
 * Ask once whether Fistful should keep the setup, and wait for the answer. Whoever
 * has just signed in has answered with that, unless something is in the way. No
 * error in here reaches the sync.
 */
export async function offerSetupCopyBeforeSync(): Promise<void> {
  try {
    const offer = await findOffer();
    if (!offer) return;
    // Signing in brought the key
    const first = hasSetupKey() ? await turnOnSetupCopy() : null;
    if (first === 'on') {
      browserStorage.set(STORAGE.FISTFUL_SETUP_OFFER_DONE, true);
      return;
    }
    const text = offer === 'join' ? JOIN_TEXT : TEXT;
    await showOfferDialog({ id: 'setup-copy-offer', title: TITLE, text }, ({ show, createSkip, finish, nextWait }) => {
      function showChoice(problem?: string): void {
        show(
          ...(problem ? [createDialogStatus(problem, 'error')] : []),
          createButton('setup-copy-offer-continue', offer === 'join' ? 'Sign in' : 'Turn on', BLUE, start),
          createSkip('Not now'),
        );
      }

      async function start(): Promise<void> {
        const signal = nextWait();
        const result = turnOn(signal);
        show(
          createDialogStatus(FINISH_IN_WINDOW, 'neutral'),
          createButton('setup-copy-offer-again', 'Reopen window', BLUE, start),
          createSkip('Not now'),
        );
        showOutcome(await result, signal);
      }

      /** The key is here by now, so nothing but Monarch is missing */
      async function startMonarch(): Promise<void> {
        const signal = nextWait();
        const isDone = signInToMonarch(signal);
        show(
          createDialogStatus(FINISH_IN_WINDOW, 'neutral'),
          createButton('setup-copy-offer-monarch', 'Reopen window', BLUE, startMonarch),
          createSkip('Not now'),
        );
        const isSignedIn = await isDone;
        if (signal.aborted) return;
        if (isSignedIn) show(createDialogStatus(GETTING_SETUP, 'neutral'), createSkip('Not now'));
        showOutcome(isSignedIn ? await turnOnSetupCopy() : 'noMonarch', signal);
      }

      function showOutcome(outcome: TurnedOn | 'stopped', signal: AbortSignal): void {
        if (signal.aborted) return;
        if (outcome === 'on') finish();
        else if (outcome === 'noMonarch' && !isMonarchConnected()) {
          show(
            createDialogStatus(NO_MONARCH, 'neutral'),
            createButton('setup-copy-offer-monarch', 'Sign in to Monarch', BLUE, startMonarch),
            createSkip('Not now'),
          );
        } else if (outcome === 'otherHousehold') {
          show(
            createDialogStatus(OTHER_HOUSEHOLD, 'error'),
            createButton('setup-copy-offer-skip', 'Not now', BLUE, finish),
            createPlainButton('setup-copy-offer-anyway', 'Use anyway', async () => {
              const wait = nextWait();
              show(createDialogStatus(GETTING_SETUP, 'neutral'), createSkip('Not now'));
              showOutcome(await turnOnSetupCopy(true), wait);
            }),
          );
        } else showChoice(describeProblem(outcome));
      }

      if (first) showOutcome(first, nextWait());
      else showChoice();
    });
    if (!isSetupCopyOn()) dropSetupKey();
    browserStorage.set(STORAGE.FISTFUL_SETUP_OFFER_DONE, true);
  } catch (error) {
    debugLog('Could not ask about the setup before the sync:', error);
  }
}

/** The key that a sync's click asked for. It stops when the sync asks again, or does not go on. */
let clicked: { key: Promise<boolean>; stop: () => void } | null = null;

/** Ask for the key if this page has none yet. Must run inside the click that starts a sync. */
export function openSetupForSync(): void {
  clicked?.stop();
  clicked = null;
  if (!needsSetupKey()) return;
  const wait = new AbortController();
  clicked = { key: getKeyFromWindow(wait.signal), stop: () => wait.abort() };
}

const BEFORE_SYNC: SetupWait = {
  id: 'setup-sync',
  title: 'Unlock to continue',
  text: 'Loads your latest settings and upload history.',
  finishInWindow: FINISH_IN_WINDOW,
  outOfReach: "Can't reach Fistful. Nothing was uploaded.",
  cancel: 'Cancel upload',
  load: loadSetupForSync,
};

/**
 * Get the newest setup, and wait for the key if need be. With the copy on, a sync starts only after it.
 * @returns Whether the sync may start. Not when the user cancelled it.
 */
export async function openSetupBeforeSync(): Promise<boolean> {
  const first = clicked;
  if (isSetupCopyOn()) showSyncStatus(GETTING_SETUP);
  const state = first ? null : await loadSetupForSync();
  const mayStart =
    state === 'ready' || (await waitForSetup(BEFORE_SYNC, state ?? (first as NonNullable<typeof first>).key));
  first?.stop();
  clicked = null;
  if (!mayStart) return false;
  await askWhoseChoices();
  return true;
}

/** Save what the sync changed, and store none of it here any more. Not to be waited for. */
export async function saveSetupAfterSync(): Promise<void> {
  if (await saveSetup()) await removeSetupOnceSaved();
}

// ── Settings ────────────────────────────────────────────────

function describeState(): string {
  const state = getSetupCopyState();
  if (state?.needsUpdate) return 'Update Monarch Uploader to sync everything';
  return state?.savedAt ? `Last synced ${new Date(state.savedAt).toLocaleString()}` : 'Not synced yet';
}

/**
 * Whether Fistful keeps the setup, and the way to change that
 * @param withUploads - Offer to send transactions as well, once it is on
 */
export function createSetupCopySetting(withUploads = false): HTMLElement {
  const body = document.createElement('div');
  body.id = 'setup-copy-setting';

  function showSwitch(isOn: boolean, onChange: () => Promise<void>): HTMLElement {
    const line = createSwitchLine(
      {
        id: isOn ? 'setup-copy-turn-off' : 'setup-copy-turn-on',
        textId: 'setup-copy-status',
        title: TITLE,
        detail: isOn ? describeState() : TEXT,
        isOn,
      },
      () => {
        // What comes next draws the switch again
        line.querySelector('input')?.setAttribute('disabled', '');
        runAsync(onChange(), 'Could not change settings sync');
      },
    );
    return line;
  }

  async function turnOff(): Promise<void> {
    if (!(await leaveSetupCopy())) {
      showOn();
      return;
    }
    turnOffSetupCopy();
    browserStorage.set(STORAGE.FISTFUL_SETUP_OFFER_DONE, true);
    showOff();
  }

  function showOn(): void {
    body.replaceChildren(showSwitch(true, turnOff), ...(withUploads ? [createUploadsSetting()] : []));
  }

  function showOff(problem?: string): void {
    dropSetupKey();
    body.replaceChildren(...(problem ? [createStatus(problem, 'error')] : []), showSwitch(false, start));
  }

  async function start(): Promise<void> {
    const wait = new AbortController();
    // Stop asking once the settings are closed or another tab is shown
    const watcher = setInterval(() => {
      if (!body.isConnected) wait.abort();
    }, 1000);
    const result = turnOn(wait.signal);
    body.replaceChildren(
      createStatus(FINISH_IN_WINDOW, 'neutral'),
      createButton('setup-copy-cancel', 'Cancel', GRAY, () => wait.abort()),
    );
    const outcome = await result;
    clearInterval(watcher);
    await showOutcome(outcome);
  }

  async function showOutcome(outcome: TurnedOn | 'stopped'): Promise<void> {
    if (outcome === 'on') {
      showOn();
      await askWhoseChoices();
      await removeSetupOnceSaved();
    } else if (outcome === 'otherHousehold') {
      body.replaceChildren(
        createStatus(OTHER_HOUSEHOLD, 'error'),
        createLine(
          createButton('setup-copy-anyway', 'Use anyway', GRAY, async () => {
            body.replaceChildren(createStatus(GETTING_SETUP, 'neutral'));
            await showOutcome(await turnOnSetupCopy(true));
          }),
          createButton('setup-copy-cancel', 'Cancel', BLUE, () => showOff()),
        ),
      );
    } else if (outcome === 'noMonarch' && !isMonarchConnected()) {
      const wait = new AbortController();
      body.replaceChildren(
        createStatus(NO_MONARCH, 'neutral'),
        createLine(
          createButton('setup-copy-monarch', 'Sign in to Monarch', BLUE, async () => {
            // The settings can be closed by now
            if (!(await signInToMonarch(wait.signal)) || !body.isConnected) return;
            body.replaceChildren(createStatus(GETTING_SETUP, 'neutral'));
            await showOutcome(await turnOnSetupCopy());
          }),
          createButton('setup-copy-cancel', 'Cancel', GRAY, () => {
            wait.abort();
            showOff();
          }),
        ),
      );
    } else showOff(describeProblem(outcome));
  }

  if (isSetupCopyOn()) showOn();
  else if (hasSetupKey()) {
    // Signing in brought the key
    body.replaceChildren(createStatus(GETTING_SETUP, 'neutral'));
    runAsync(turnOnSetupCopy().then(showOutcome), 'Could not get the setup');
  } else showOff();
  return body;
}
