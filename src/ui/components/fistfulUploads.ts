/**
 * Fistful Uploads
 * The switch for sending transactions to Fistful in addition to Monarch, and the
 * way to bring the history from there
 */

import { debugLog } from '../../core/utils';
import { getMigrated, getUploadKeys } from '../../services/fistfulUploads/uploadKeys';
import { getUnfinished } from '../../services/migration/migrate';
import { listMonarchAccounts } from '../../services/migration/monarchAccounts';
import { newHandoverCode } from '../../services/setup/setupLock';
import { turnOffUploads, turnOnUploads } from '../../services/setup/setupSession';
import { runAsync } from '../handleAsync';
import toast from '../toast';
import { closeWindow, createButton, createStatus, openConnectWindow } from './fistfulSignIn';
import { showMigration } from './migrationDialog';
import { createOutlinedButton, formatCount, make, nameAccounts, nameTransactions } from './migrationParts';
import { FINISH_IN_WINDOW, POPUP_BLOCKED } from './setupDialog';
import { createLine, createSwitchLine, createText } from './setupHome';

const TITLE = 'Transaction sync';
const DETAIL = 'With categories, tags and notes, in addition to Monarch. Encrypted on your device.';
const FAILED = "Couldn't turn it on. Try again.";
const GRAY = '#6c757d';
const BLUE = '#0073b1';

const createSuggested = (id: string, text: string, onClick: () => unknown): HTMLButtonElement =>
  createButton(id, text, BLUE, onClick);

/** How much of the history in Monarch is copied, and the way to copy more. At any time, also with the switch off. */
function createMigrationLine(onChange: () => void): HTMLElement {
  const unfinished = [...getUnfinished().values()];
  const finished = [...getMigrated().values()].filter((account) => account.finished).length;
  const start = async (from: 'settings' | 'again'): Promise<void> => {
    await showMigration(from);
    onChange();
  };
  const label = unfinished.length > 0 ? 'Resume' : finished > 0 ? 'Migrate more' : 'Migrate';
  const press = (from: 'settings' | 'again') => (): void => runAsync(start(from), 'Could not migrate from Monarch');
  const create = unfinished.length > 0 ? createSuggested : createOutlinedButton;
  const button = create('fistful-migrate', label, press('settings'));
  button.style.flexShrink = '0';

  const line = (detail: string): HTMLElement => createText('fistful-migrate-text', 'Migrate from Monarch', detail);
  if (unfinished.length > 0) {
    const total = unfinished.reduce((sum, account) => sum + account.total, 0);
    const copied = unfinished.reduce((sum, account) => sum + Math.min(account.copied, account.total), 0);
    const text = line(`Paused at ${formatCount(copied)} of ${nameTransactions(total)}`);
    const bar = make('div', `height: 100%; width: ${(copied / Math.max(total, 1)) * 100}%; background: #35488f;`);
    text.append(
      make(
        'div',
        'height: 5px; margin-top: 6px; border-radius: 3px; overflow: hidden; background: var(--mu-bg-tertiary, #eee);',
        bar,
      ),
    );
    return createLine(text, button);
  }
  if (finished === 0) return createLine(line('Transactions, categories, tags and notes'), button);

  const again = createOutlinedButton('fistful-migrate-again', 'Migrate again', press('again'));
  again.style.flexShrink = '0';
  const body = createLine(line(`${nameAccounts(finished)} migrated`), button, again);
  // On a phone, the buttons go under the text
  body.style.flexWrap = 'wrap';
  // Monarch knows how many there are
  listMonarchAccounts().then(
    (accounts) => {
      const migrated = getMigrated();
      const done = accounts.filter(({ id }) => migrated.get(id)?.finished).length;
      if (done > 0 && done === accounts.length) {
        body.replaceChildren(line(`All ${nameAccounts(done)} migrated`), again);
        return;
      }
      const text = line(`${done} of ${nameAccounts(accounts.length)} migrated`);
      // None is left to go through again once they are all gone from Monarch
      body.replaceChildren(text, button, ...(done > 0 ? [again] : []));
    },
    (error) => debugLog('Could not count the accounts in Monarch:', error),
  );
  return body;
}

/** Whether transactions go to Fistful as well, and the way to change that */
export function createUploadsSetting(): HTMLElement {
  const body = document.createElement('div');
  body.id = 'fistful-uploads-setting';
  body.style.marginTop = '15px';

  function show(problem?: string): void {
    const isOn = getUploadKeys() !== null;
    const line = createSwitchLine(
      {
        id: 'fistful-uploads-switch',
        textId: 'fistful-uploads-text',
        title: TITLE,
        detail: DETAIL,
        isOn,
      },
      () => {
        if (!isOn) {
          runAsync(start(), 'Could not start sending transactions');
          return;
        }
        turnOffUploads();
        show();
      },
    );
    const migration = createMigrationLine(show);
    migration.style.marginTop = '15px';
    body.replaceChildren(...(problem ? [createStatus(problem, 'error')] : []), line, migration);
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
