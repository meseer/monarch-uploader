/**
 * Fistful Uploads
 * The switch for sending transactions to Fistful in addition to Monarch
 */

import { getAllManifests } from '../../core/integrationRegistry';
import { getUploadKeys } from '../../services/fistfulUploads/uploadKeys';
import { newHandoverCode } from '../../services/setup/setupLock';
import { turnOffUploads, turnOnUploads } from '../../services/setup/setupSession';
import { runAsync } from '../handleAsync';
import toast from '../toast';
import { closeWindow, createButton, createStatus, openConnectWindow } from './fistfulSignIn';
import { FINISH_IN_WINDOW, POPUP_BLOCKED } from './setupDialog';
import { createSwitchLine } from './setupHome';

const TITLE = 'Send transactions to Fistful';
const FAILED = "Couldn't turn it on. Try again.";
const GRAY = '#6c757d';

function describe(): string {
  const names = getAllManifests()
    .filter(({ capabilities }) => capabilities?.hasBankFacts)
    .map(({ displayName }) => displayName);
  return `In addition to Monarch. Encrypted on your device. ${names.join(' and ')} only.`;
}

/** Whether transactions go to Fistful as well, and the way to change that */
export function createUploadsSetting(): HTMLElement {
  const body = document.createElement('div');
  body.id = 'fistful-uploads-setting';
  body.style.marginTop = '15px';

  function show(problem?: string): void {
    const isOn = getUploadKeys() !== null;
    const line = createSwitchLine(
      { id: 'fistful-uploads-switch', textId: 'fistful-uploads-text', title: TITLE, detail: describe(), isOn },
      () => {
        if (!isOn) {
          runAsync(start(), 'Could not start sending transactions');
          return;
        }
        turnOffUploads();
        show();
      },
    );
    body.replaceChildren(...(problem ? [createStatus(problem, 'error')] : []), line);
  }

  /** Must run inside the click, or the browser blocks the window */
  async function start(): Promise<void> {
    const code = newHandoverCode();
    const keyWindow = openConnectWindow(code, 'uploads');
    if (!keyWindow) {
      toast.show(POPUP_BLOCKED, 'error', 5000);
      show();
      return;
    }
    const wait = new AbortController();
    // Stop asking once the settings are closed or another tab is shown
    const watcher = setInterval(() => {
      if (!body.isConnected) wait.abort();
    }, 1000);
    body.replaceChildren(
      createStatus(FINISH_IN_WINDOW, 'neutral'),
      createButton('fistful-uploads-cancel', 'Cancel', GRAY, () => wait.abort()),
    );
    const isOn = await turnOnUploads(code, wait.signal);
    clearInterval(watcher);
    if (isOn) closeWindow(keyWindow);
    show(isOn || wait.signal.aborted ? undefined : FAILED);
  }

  show();
  return body;
}
