/**
 * Setup Home
 * A browser stores none of the setup once Fistful has it. Here the user gets to
 * the settings after that, and leaves Fistful without losing anything
 */

import { getSetupOnlyOnFistful } from '../../core/storageAdapter';
import { isSetupCopyOn, isSetupMissing, keepSetupHereToo } from '../../services/setup/setupCopy';
import { completeRecords, withoutRemoval } from '../../services/setup/setupHome';
import { loadSetup, needsSetupKey, turnOffSetupCopy } from '../../services/setup/setupSession';
import { createButton, createPlainButton } from './fistfulSignIn';
import { createDialogStatus, showOfferDialog } from './offerDialog';
import { FINISH_IN_WINDOW, getKeyFromWindow, waitForSetup, type SetupWait } from './setupDialog';
import { createToggleSwitch } from './settingsModalHelpers';

const BLUE = '#0073b1';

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
  small.style.cssText = 'font-size: 13px; color: var(--mu-text-secondary, #666);';
  small.textContent = detail;
  text.append(strong, small);
  return text;
}

/** A setting with its name, a few words about it, and a switch */
export function createSwitchLine(
  { id, textId, title, detail, isOn }: { id: string; textId: string; title: string; detail: string; isOn: boolean },
  onChange: (isOn: boolean) => void,
): HTMLElement {
  const toggle = createToggleSwitch(isOn, onChange, false);
  toggle.id = id;
  toggle.style.flexShrink = '0';
  toggle.querySelector('input')?.setAttribute('aria-label', title);
  return createLine(createText(textId, title, detail), toggle);
}

// ── Before the settings ─────────────────────────────────────

const START_EMPTY = 'This browser will start empty. Past transactions may upload again.';

const BEFORE_SETTINGS: SetupWait = {
  id: 'setup-settings',
  title: 'Unlock your settings',
  text: 'They are not stored in this browser.',
  finishInWindow: FINISH_IN_WINDOW,
  outOfReach: "Can't reach Fistful.",
  cancel: 'Cancel',
  load: loadSetup,
  createWayOut: ({ show, goOn, back, createCancel }) =>
    createPlainButton('setup-settings-leave', 'Turn off sync here', () =>
      show(
        createDialogStatus(START_EMPTY, 'error'),
        createButton('setup-settings-back', 'Back', BLUE, back),
        createPlainButton('setup-settings-empty', 'Start empty', () => {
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

// ── Before this browser goes on alone ───────────────────────

const GO_ON_ALONE = 'Without the upload history from your other browsers, past transactions may upload again.';

/**
 * Before the copy is turned off here, or the user signs out: get what this
 * browser needs to go on alone.
 * @returns Whether to go on. Not when the user cancelled.
 */
export const leaveSetupCopy = (): Promise<boolean> => withoutRemoval(prepareToLeave);

async function prepareToLeave(): Promise<boolean> {
  if (!isSetupCopyOn() || isSetupMissing()) return true;
  const isOnlyThere = getSetupOnlyOnFistful() !== null;
  if (!isOnlyThere && !needsSetupKey() && (await completeRecords()) === null) return true;

  let mayLeave = false;
  await showOfferDialog(
    {
      id: 'setup-leave',
      title: isOnlyThere ? 'Keep a local copy?' : 'Get upload history?',
      text: isOnlyThere
        ? 'Your settings and upload history are not stored in this browser. The synced copy stays on Fistful.'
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
        show(createDialogStatus('Getting upload history', 'neutral'), cancel());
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
          createPlainButton('setup-leave-without', 'Skip', keep),
          cancel(),
        );
      }

      if (!isOnlyThere) {
        showNext();
        return;
      }
      show(
        createButton('setup-leave-keep', 'Keep copy', BLUE, () => (needsSetupKey() ? unlock() : complete())),
        createPlainButton('setup-leave-nothing', "Don't keep", leave),
        cancel(),
      );
    },
  );
  return mayLeave;
}
