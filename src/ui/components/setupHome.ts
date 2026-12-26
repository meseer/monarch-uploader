/**
 * Setup Home
 * Where the user has this browser stop storing the setup, gets to the settings
 * after that, takes it back, and leaves Fistful without losing anything
 */

import { getSetupOnlyOnFistful } from '../../core/storageAdapter';
import { isSetupCopyOn, isSetupMissing, keepSetupHereToo } from '../../services/setup/setupCopy';
import {
  completeRecords,
  finishRemovalOffer,
  removeSetupHere,
  shouldOfferRemoval,
} from '../../services/setup/setupHome';
import { loadSetup, needsSetupKey, turnOffSetupCopy } from '../../services/setup/setupSession';
import { createButton, createPlainButton, createStatus } from './fistfulSignIn';
import { createDialogStatus, showOfferDialog } from './offerDialog';
import { FINISH_IN_WINDOW, getKeyFromWindow, waitForSetup, type SetupWait } from './setupDialog';
import { askWhoseChoices } from './setupDifferences';

const BLUE = '#0073b1';
const GRAY = '#6c757d';
const AFTER_REMOVAL = 'After that, a page you have just opened asks for your passkey before a sync or the settings.';
const CHECKING = 'Checking that Fistful has all of it';

// ── Lines of the settings ───────────────────────────────────

export function createLine(...elements: HTMLElement[]): HTMLElement {
  const line = document.createElement('div');
  line.style.cssText = 'display: flex; align-items: center; gap: 10px;';
  line.append(...elements);
  return line;
}

export function createText(id: string, title: string, detail: string): HTMLElement {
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

/** Whether this browser stores the setup too, and the way to change that */
export function createSetupHomeLine(): HTMLElement {
  const body = document.createElement('div');
  body.id = 'setup-home-setting';
  body.style.marginTop = '12px';

  function show(problem?: string): void {
    const line = getSetupOnlyOnFistful()
      ? createLine(
          createText(
            'setup-home-status',
            'This browser stores none of it',
            'It comes from Fistful each time you open a page.',
          ),
          createButton('setup-home-store', 'Store it here too', GRAY, () => {
            keepSetupHereToo();
            show();
          }),
        )
      : createLine(
          createText('setup-home-status', 'This browser stores it too', `You can remove it here. ${AFTER_REMOVAL}`),
          createButton('setup-home-remove', 'Remove it here', GRAY, remove),
        );
    body.replaceChildren(...(problem ? [createStatus(problem, 'error')] : []), line);
  }

  async function remove(): Promise<void> {
    const wait = new AbortController();
    // Stop asking once the settings are closed or another tab is shown
    const watcher = setInterval(() => {
      if (!body.isConnected) wait.abort();
    }, 1000);
    if (needsSetupKey()) {
      const key = getKeyFromWindow(wait.signal);
      body.replaceChildren(
        createStatus(FINISH_IN_WINDOW, 'neutral'),
        createButton('setup-home-cancel', 'Cancel', GRAY, () => wait.abort()),
      );
      if (!(await key)) {
        clearInterval(watcher);
        show();
        return;
      }
    }
    clearInterval(watcher);
    body.replaceChildren(createStatus(CHECKING, 'neutral'));
    await askWhoseChoices();
    show((await removeSetupHere()) ?? undefined);
  }

  show();
  return body;
}

// ── Before the settings ─────────────────────────────────────

const START_EMPTY = 'This browser would start with an empty setup, and your next sync could upload transactions again';

const BEFORE_SETTINGS: SetupWait = {
  id: 'setup-settings',
  title: 'Your setup is on Fistful',
  text: 'This browser stores none of it, so it has to come from there first.',
  finishInWindow: FINISH_IN_WINDOW,
  outOfReach: "Fistful can't be reached",
  cancel: 'Cancel',
  load: loadSetup,
  createWayOut: ({ show, goOn, back, createCancel }) =>
    createPlainButton('setup-settings-leave', 'Use this browser without it', () =>
      show(
        createDialogStatus(START_EMPTY, 'error'),
        createButton('setup-settings-back', 'Go back', BLUE, back),
        createPlainButton('setup-settings-empty', 'Start with an empty setup', () => {
          turnOffSetupCopy();
          goOn();
        }),
        createCancel(),
      ),
    ),
};

/**
 * Get the setup before the user changes it, if it is not here. Must run inside the click.
 * @returns Whether it is there
 */
export async function openSetupForSettings(): Promise<boolean> {
  if (!isSetupMissing()) return true;
  const wait = new AbortController();
  const start = needsSetupKey() ? getKeyFromWindow(wait.signal) : await loadSetup();
  const mayOpen = start === 'ready' || (await waitForSetup(BEFORE_SETTINGS, start));
  wait.abort();
  return mayOpen;
}

// ── The offer, once it is proven ────────────────────────────

/** Ask once whether this browser should stop storing the setup. The sync waits for the answer. */
export async function offerSetupRemoval(): Promise<void> {
  if (!(await shouldOfferRemoval())) return;
  await showOfferDialog(
    {
      id: 'setup-removal',
      title: 'Fistful has your whole setup',
      text: `After each of your last syncs it was the same there as in this browser, so this browser can stop storing it. ${AFTER_REMOVAL}`,
    },
    ({ show, createSkip, finish }) => {
      async function remove(): Promise<void> {
        show(createDialogStatus(CHECKING, 'neutral'));
        const problem = await removeSetupHere();
        if (problem) show(createDialogStatus(problem, 'error'), createSkip('Continue with the sync'));
        else finish();
      }
      show(createButton('setup-removal-remove', 'Remove it here', BLUE, remove), createSkip('Not now'));
    },
  );
  finishRemovalOffer();
}

// ── Before this browser goes on alone ───────────────────────

const GO_ON_ALONE =
  'This browser first gets the record of what your other browsers uploaded. Without it, your next sync could upload some of that again.';

/**
 * Before the copy is turned off here, or the user signs out: get what this
 * browser needs to go on alone.
 * @returns Whether to go on. Not when the user cancelled.
 */
export async function leaveSetupCopy(): Promise<boolean> {
  if (!isSetupCopyOn() || isSetupMissing()) return true;
  const isOnlyThere = getSetupOnlyOnFistful() !== null;
  if (!isOnlyThere && !needsSetupKey() && (await completeRecords()) === null) return true;

  let mayLeave = false;
  await showOfferDialog(
    {
      id: 'setup-leave',
      title: isOnlyThere ? 'Keep your setup in this browser?' : 'Before this browser goes on alone',
      text: isOnlyThere
        ? 'It is only on Fistful now. If you keep it, it comes with the record of what all your browsers uploaded, so nothing reaches Monarch twice.'
        : GO_ON_ALONE,
    },
    ({ show, createSkip, finish, nextWait }) => {
      const cancel = (): HTMLElement => createSkip('Cancel');
      const leave = (): void => {
        mayLeave = true;
        finish();
      };
      const keep = (): void => {
        keepSetupHereToo();
        leave();
      };

      async function complete(): Promise<void> {
        const signal = nextWait();
        show(createDialogStatus('Getting the record', 'neutral'), cancel());
        const problem = await completeRecords();
        if (signal.aborted) return;
        if (problem) showNext(problem);
        else keep();
      }

      async function unlock(): Promise<void> {
        const signal = nextWait();
        const key = getKeyFromWindow(signal);
        show(createDialogStatus(FINISH_IN_WINDOW, 'neutral'), cancel());
        const hasCome = await key;
        if (signal.aborted) return;
        if (hasCome) await complete();
        else showNext();
      }

      function showNext(problem?: string): void {
        const isLocked = needsSetupKey();
        show(
          ...(problem && !isLocked ? [createDialogStatus(problem, 'error')] : []),
          isLocked
            ? createButton('setup-leave-unlock', 'Unlock', BLUE, unlock)
            : createButton('setup-leave-retry', 'Try again', BLUE, complete),
          createPlainButton('setup-leave-without', 'Go on without the record', keep),
          cancel(),
        );
      }

      if (!isOnlyThere) {
        showNext();
        return;
      }
      show(
        createButton('setup-leave-keep', 'Keep it here', BLUE, () => (needsSetupKey() ? unlock() : complete())),
        createPlainButton('setup-leave-nothing', 'Leave nothing here', leave),
        cancel(),
      );
    },
  );
  return mayLeave;
}
