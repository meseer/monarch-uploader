/**
 * Setup Copy
 * Where the user turns on that Fistful keeps the setup, and the window that
 * gives this page the key
 */

import { STORAGE } from '../../core/config';
import { browserStorage } from '../../core/storageAdapter';
import { debugLog } from '../../core/utils';
import { getFistfulConnection, isFistfulEnabled } from '../../services/fistful';
import { getSetupCopyState, isSetupCopyOn } from '../../services/setup/setupCopy';
import { newHandoverCode } from '../../services/setup/setupLock';
import {
  loadSetupForSync, needsSetupKey, saveSetup, turnOffSetupCopy, turnOnSetupCopy, waitForSetupKey,
} from '../../services/setup/setupSession';
import toast from '../toast';
import {
  closeWindow, createButton, createStatus, openConnectWindow,
} from './fistfulSignIn';
import { createDialogStatus, showOfferDialog } from './offerDialog';

const TITLE = 'Use your setup in all your browsers';
const TEXT = 'Fistful can keep your settings, accounts and mappings. What is about your accounts is locked with a passkey, so only you can read it.';
const FINISH_IN_WINDOW = 'Finish in the window that opened';
const NOT_SAVED = 'Your setup could not be saved to Fistful. Please try again later';
const POPUP_BLOCKED = 'Popup blocked. Please allow popups for this site and try again.';
const BLUE = '#0073b1';
const GRAY = '#6c757d';
/** How long a sync waits to hear whether there is something to ask */
const CHECK_TIMEOUT_MS = 3000;

/**
 * Open the window, and wait for the key. Must run inside the click, or the browser blocks the window.
 * @returns Whether the key came, or null when the browser blocked the window
 */
async function getKeyFromWindow(signal: AbortSignal): Promise<boolean | null> {
  const code = newHandoverCode();
  const keyWindow = openConnectWindow(code);
  if (!keyWindow) return null;
  const hasCome = await waitForSetupKey(code, signal);
  if (hasCome) closeWindow(keyWindow);
  return hasCome;
}

/** The whole of turning it on. Must run inside the click. */
async function turnOn(signal: AbortSignal): Promise<'on' | 'stopped' | 'failed'> {
  const hasCome = await getKeyFromWindow(signal);
  if (hasCome === null) toast.show(POPUP_BLOCKED, 'error', 5000);
  if (!hasCome || signal.aborted) return 'stopped';
  return await turnOnSetupCopy() ? 'on' : 'failed';
}

// ── Before a sync ───────────────────────────────────────────

async function canBeAsked(): Promise<boolean> {
  if (!isFistfulEnabled() || isSetupCopyOn() || browserStorage.get(STORAGE.FISTFUL_SETUP_OFFER_DONE, false) === true) return false;
  const tooLate = new Promise<false>((resolve) => { setTimeout(() => resolve(false), CHECK_TIMEOUT_MS); });
  const answer = getFistfulConnection().then((connection) => connection?.setupOwner !== undefined, () => false);
  return Promise.race([answer, tooLate]);
}

/** Ask once whether Fistful should keep the setup, and wait for the answer. No error in here reaches the sync. */
export async function offerSetupCopyBeforeSync(): Promise<void> {
  try {
    if (!await canBeAsked()) return;
    await showOfferDialog({ id: 'setup-copy-offer', title: TITLE, text: TEXT }, ({ show, createSkip, finish, nextWait }) => {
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
        const outcome = await result;
        if (signal.aborted) return;
        if (outcome === 'on') finish();
        else showChoice(outcome === 'failed' ? NOT_SAVED : undefined);
      }

      showChoice();
    });
    browserStorage.set(STORAGE.FISTFUL_SETUP_OFFER_DONE, true);
  } catch (error) {
    debugLog('Could not ask about the setup before the sync:', error);
  }
}

/** The key that a sync's click asked for. It stops when the sync asks again, or does not go on. */
let clicked: { key: Promise<boolean | null>; stop: () => void } | null = null;

/** Ask for the key if this page has none yet. Must run inside the click that starts a sync. */
export function openSetupForSync(): void {
  clicked?.stop();
  clicked = null;
  if (!needsSetupKey()) return;
  const wait = new AbortController();
  clicked = { key: getKeyFromWindow(wait.signal), stop: () => wait.abort() };
}

const SYNC_TITLE = 'Your setup is on Fistful';
const SYNC_TEXT = 'It also knows what your other browsers have uploaded, so nothing reaches Monarch twice. A sync needs it to start.';
const OUT_OF_REACH = 'Fistful can\'t be reached. Nothing was synced';

/**
 * Get the newest setup, and wait for the key if need be. With the copy on, a sync starts only after it.
 * @returns Whether the sync may start. Not when the user cancelled it.
 */
export async function openSetupBeforeSync(): Promise<boolean> {
  const first = clicked;
  let state = first ? 'locked' as const : await loadSetupForSync();
  if (state === 'ready') return true;
  let mayStart = false;
  await showOfferDialog({ id: 'setup-sync', title: SYNC_TITLE, text: SYNC_TEXT }, ({ show, createSkip, finish, nextWait }) => {
    const cancel = (): HTMLElement => createSkip('Cancel the sync');

    async function load(): Promise<void> {
      const signal = nextWait();
      show(createDialogStatus('Getting your setup', 'neutral'), cancel());
      state = await loadSetupForSync();
      if (signal.aborted) return;
      if (state === 'ready') {
        mayStart = true;
        finish();
      } else if (state === 'locked') {
        show(createButton('setup-sync-unlock', 'Unlock', BLUE, unlock), cancel());
      } else {
        show(createDialogStatus(OUT_OF_REACH, 'error'), createButton('setup-sync-retry', 'Try again', BLUE, load), cancel());
      }
    }

    async function waitFor(key: Promise<boolean | null>, signal: AbortSignal): Promise<void> {
      show(
        createDialogStatus(`${FINISH_IN_WINDOW}. Your sync starts after that`, 'neutral'),
        createButton('setup-sync-again', 'Open the window again', BLUE, unlock),
        cancel(),
      );
      const hasCome = await key;
      if (signal.aborted) return;
      if (hasCome === null) toast.show(POPUP_BLOCKED, 'error', 5000);
      if (hasCome) await load();
      else show(createButton('setup-sync-unlock', 'Unlock', BLUE, unlock), cancel());
    }

    function unlock(): void {
      const signal = nextWait();
      waitFor(getKeyFromWindow(signal), signal);
    }

    if (first) waitFor(first.key, nextWait());
    else if (state === 'locked') show(createButton('setup-sync-unlock', 'Unlock', BLUE, unlock), cancel());
    else show(createDialogStatus(OUT_OF_REACH, 'error'), createButton('setup-sync-retry', 'Try again', BLUE, load), cancel());
  });
  first?.stop();
  clicked = null;
  return mayStart;
}

/** Save what the sync changed. Not to be waited for. */
export async function saveSetupAfterSync(): Promise<void> {
  await saveSetup();
}

// ── Settings ────────────────────────────────────────────────

function createLine(...elements: HTMLElement[]): HTMLElement {
  const line = document.createElement('div');
  line.style.cssText = 'display: flex; align-items: center; gap: 10px;';
  line.append(...elements);
  return line;
}

function createText(id: string, title: string, detail: string): HTMLElement {
  const text = document.createElement('div');
  text.id = id;
  text.style.cssText = 'flex: 1; min-width: 0; line-height: 1.4;';
  const strong = document.createElement('div');
  strong.style.fontWeight = '500';
  strong.textContent = title;
  const small = document.createElement('div');
  small.style.cssText = 'font-size: 0.9em; color: var(--mu-text-secondary, #666);';
  small.textContent = detail;
  text.append(strong, small);
  return text;
}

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
    body.replaceChildren(createLine(
      createText('setup-copy-status', 'Fistful keeps your setup', describeState()),
      createButton('setup-copy-turn-off', 'Turn off', GRAY, () => {
        turnOffSetupCopy();
        browserStorage.set(STORAGE.FISTFUL_SETUP_OFFER_DONE, true);
        showOff();
      }),
    ));
  }

  function showOff(problem?: string): void {
    body.replaceChildren(
      ...(problem ? [createStatus(problem, 'error')] : []),
      createLine(createText('setup-copy-status', TITLE, TEXT), createButton('setup-copy-turn-on', 'Turn on', BLUE, start)),
    );
  }

  async function start(): Promise<void> {
    const wait = new AbortController();
    // Stop asking once the settings are closed or another tab is shown
    const watcher = setInterval(() => { if (!body.isConnected) wait.abort(); }, 1000);
    const result = turnOn(wait.signal);
    body.replaceChildren(
      createStatus(FINISH_IN_WINDOW, 'neutral'),
      createButton('setup-copy-cancel', 'Cancel', GRAY, () => wait.abort()),
    );
    const outcome = await result;
    clearInterval(watcher);
    if (outcome === 'on') showOn();
    else showOff(outcome === 'failed' ? NOT_SAVED : undefined);
  }

  if (isSetupCopyOn()) showOn();
  else showOff();
  return body;
}
