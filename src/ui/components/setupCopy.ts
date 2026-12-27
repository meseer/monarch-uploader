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
import { countProof } from '../../services/setup/setupHome';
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
import { createLine, createSetupHomeLine, createText, leaveSetupCopy, offerSetupRemoval } from './setupHome';

const TITLE = 'Use your setup in all your browsers';
const TEXT =
  'Fistful can keep your settings, accounts and mappings. What is about your accounts is locked with a passkey, so only you can read it. Turn it on in every browser you sync with.';
const RESTORE_TITLE = 'Get your setup from your other browser';
const RESTORE_TEXT = 'Your settings, accounts and mappings are on Fistful. Your passkey unlocks them here.';
const NOT_SAVED = 'Your setup could not be saved to Fistful. Please try again later';
const NO_MONARCH = "Monarch can't be reached. Sign in there first, then try again";
const PROBLEMS: Record<string, string> = { failed: NOT_SAVED, noMonarch: NO_MONARCH };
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
async function findOffer(): Promise<'restore' | 'save' | null> {
  if (!isFistfulEnabled() || isSetupCopyOn()) return null;
  const isAnswered = browserStorage.get(STORAGE.FISTFUL_SETUP_OFFER_DONE, false) === true;
  if (isAnswered && readAccountContents().length > 0) return null;
  const tooLate = new Promise<null>((resolve) => {
    setTimeout(() => resolve(null), CHECK_TIMEOUT_MS);
  });
  const find = async (): Promise<'restore' | 'save' | null> => {
    const connection = await getFistfulConnection();
    if (!connection?.setupOwner) return null;
    if (await isSetupOnFistful()) return 'restore';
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
    const words = offer === 'restore' ? { title: RESTORE_TITLE, text: RESTORE_TEXT } : { title: TITLE, text: TEXT };
    await showOfferDialog({ id: 'setup-copy-offer', ...words }, ({ show, createSkip, finish, nextWait }) => {
      function showChoice(problem?: string): void {
        show(
          ...(problem ? [createDialogStatus(problem, 'error')] : []),
          createButton('setup-copy-offer-continue', 'Continue', BLUE, start),
          createSkip('Not now'),
        );
      }

      async function start(): Promise<void> {
        const signal = nextWait();
        const result = turnOn(signal);
        show(
          createDialogStatus(`${FINISH_IN_WINDOW}. Your sync starts after that`, 'neutral'),
          createButton('setup-copy-offer-again', 'Open the window again', BLUE, start),
          createSkip('Not now'),
        );
        showOutcome(await result, signal);
      }

      function showOutcome(outcome: TurnedOn | 'stopped', signal: AbortSignal): void {
        if (signal.aborted) return;
        if (outcome === 'on') finish();
        else if (outcome === 'otherHousehold') {
          show(
            createDialogStatus(OTHER_HOUSEHOLD, 'error'),
            createButton('setup-copy-offer-skip', 'Not now', BLUE, finish),
            createPlainButton('setup-copy-offer-anyway', 'Use it anyway', async () => {
              const wait = nextWait();
              show(createDialogStatus(GETTING_SETUP, 'neutral'), createSkip('Not now'));
              showOutcome(await turnOnSetupCopy(true), wait);
            }),
          );
        } else showChoice(PROBLEMS[outcome]);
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
  title: 'Your setup is on Fistful',
  text: 'It also knows what your other browsers have uploaded, so nothing reaches Monarch twice. A sync needs it to start.',
  finishInWindow: `${FINISH_IN_WINDOW}. Your sync starts after that`,
  outOfReach: "Fistful can't be reached. Nothing was synced",
  cancel: 'Cancel the sync',
  load: loadSetupForSync,
};

/**
 * Get the newest setup, and wait for the key if need be. With the copy on, a sync starts only after it.
 * @returns Whether the sync may start. Not when the user cancelled it.
 */
export async function openSetupBeforeSync(): Promise<boolean> {
  const first = clicked;
  const state = first ? null : await loadSetupForSync();
  const mayStart =
    state === 'ready' || (await waitForSetup(BEFORE_SYNC, state ?? (first as NonNullable<typeof first>).key));
  first?.stop();
  clicked = null;
  if (!mayStart) return false;
  await askWhoseChoices();
  await offerSetupRemoval();
  return true;
}

/** Save what the sync changed. Not to be waited for. */
export async function saveSetupAfterSync(): Promise<void> {
  if (await saveSetup()) await countProof();
}

// ── Settings ────────────────────────────────────────────────

function describeState(): string {
  const state = getSetupCopyState();
  if (state?.needsUpdate) return 'Update Monarch Uploader. Some of it was saved by a newer version';
  return state?.savedAt ? `Last saved ${new Date(state.savedAt).toLocaleString()}` : 'Not saved yet';
}

/** Whether Fistful keeps the setup, and the way to change that */
export function createSetupCopySetting(): HTMLElement {
  const body = document.createElement('div');
  body.id = 'setup-copy-setting';
  body.style.cssText = 'margin-top: 15px; padding-top: 15px; border-top: 1px solid var(--mu-border, #e0e0e0);';

  function showOn(): void {
    const turnOffButton = createButton('setup-copy-turn-off', 'Turn off', GRAY, async () => {
      turnOffButton.disabled = true;
      if (!(await leaveSetupCopy())) {
        turnOffButton.disabled = false;
        return;
      }
      turnOffSetupCopy();
      browserStorage.set(STORAGE.FISTFUL_SETUP_OFFER_DONE, true);
      showOff();
    });
    body.replaceChildren(
      createLine(createText('setup-copy-status', 'Fistful keeps your setup', describeState()), turnOffButton),
      createSetupHomeLine(),
    );
  }

  function showOff(problem?: string): void {
    dropSetupKey();
    body.replaceChildren(
      ...(problem ? [createStatus(problem, 'error')] : []),
      createLine(
        createText('setup-copy-status', TITLE, TEXT),
        createButton('setup-copy-turn-on', 'Turn on', BLUE, start),
      ),
    );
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
    } else if (outcome === 'otherHousehold') {
      body.replaceChildren(
        createStatus(OTHER_HOUSEHOLD, 'error'),
        createLine(
          createButton('setup-copy-anyway', 'Use it anyway', GRAY, async () => {
            body.replaceChildren(createStatus(GETTING_SETUP, 'neutral'));
            await showOutcome(await turnOnSetupCopy(true));
          }),
          createButton('setup-copy-cancel', 'Cancel', BLUE, () => showOff()),
        ),
      );
    } else showOff(PROBLEMS[outcome]);
  }

  if (isSetupCopyOn()) showOn();
  else if (hasSetupKey()) {
    // Signing in brought the key
    body.replaceChildren(createStatus(GETTING_SETUP, 'neutral'));
    runAsync(turnOnSetupCopy().then(showOutcome), 'Could not get the setup');
  } else showOff();
  return body;
}
