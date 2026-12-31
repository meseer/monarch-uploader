/**
 * Migration Dialog
 * Asks which of the user's history to copy from Monarch to Fistful. Before a
 * sync it is offered once, and the settings have it at any time.
 */

import { debugLog } from '../../core/utils';
import { getFistfulConnection, isFistfulEnabled } from '../../services/fistful';
import { answerMigration, getUploadKeys, isMigrationAnswered } from '../../services/fistfulUploads/uploadKeys';
import { forgetGone, getUnfinished } from '../../services/migration/migrate';
import { listMonarchAccounts } from '../../services/migration/monarchAccounts';
import { isSetupCopyOn } from '../../services/setup/setupCopy';
import { saveSetup } from '../../services/setup/setupSession';
import { handleAsync, runAsync } from '../handleAsync';
import toast from '../toast';
import { createButton, createPlainButton, createStatus } from './fistfulSignIn';
import { createAccountPicker } from './migrationAccounts';
import {
  createActions,
  createChecklist,
  createDetail,
  createHeader,
  createHint,
  createOutlinedButton,
  createTitle,
  LINE,
  make,
  nameAccounts,
  nameTransactions,
  openMigrationModal,
} from './migrationParts';
import {
  beginMigration,
  countTransactions,
  findLeft,
  isMigrated,
  MIGRATION_FAILED,
  type Migration,
} from './migrationRun';

const BLUE = '#0073b1';
const CHECK_TIMEOUT_MS = 3000;
const NO_MONARCH = "Can't reach Monarch.";
const TITLE = 'Migrate from Monarch';

/** @returns Whether they are there. Never throws. */
async function loadAccounts(migration: Migration): Promise<boolean> {
  try {
    migration.accounts = await listMonarchAccounts();
    return true;
  } catch (error) {
    debugLog('Could not list the accounts in Monarch:', error);
    return false;
  }
}

// ── The offer ───────────────────────────────────────────────

function answerInBackground(): void {
  answerMigration();
  saveSetup().catch((error) => debugLog('Could not save the answer about the migration:', error));
}

function skip({ accounts, close }: Migration): void {
  // Not an answer while nobody could tell what there is
  if (accounts.length > 0) answerInBackground();
  close('Skipped. You can migrate any time in Settings.');
}

/** @param problem - From the passkey, or why there is nothing to choose from */
function showOffer(migration: Migration, problem?: string): void {
  const { modal, accounts } = migration;
  const left = findLeft(migration);
  const isUnknown = accounts.length === 0 && problem !== undefined;
  const back = (failure?: string): void => showOffer(migration, failure);
  const amount = make('span', '', 'Counting transactions');
  if (left.length > 0) {
    const transactions = make('strong', '', nameTransactions(countTransactions(left)));
    amount.replaceChildren(transactions, ` from ${nameAccounts(left.length)}`);
  }
  const choices = [
    createOutlinedButton('migration-select', 'Select accounts', () => showPicker(migration, back)),
    createButton(
      'migration-start-all',
      'Migrate all',
      BLUE,
      handleAsync(MIGRATION_FAILED, () => beginMigration(migration, left, back)),
    ),
  ];
  choices.forEach((button) => (button.disabled = accounts.length === 0));
  const retry = createButton(
    'migration-retry',
    'Try again',
    BLUE,
    handleAsync(MIGRATION_FAILED, () => loadOffer(migration)),
  );
  const foot = createHint(
    'Migrate any time in Settings. For now, Fistful only stores your transactions. The rest of its features are being built.',
  );
  foot.style.cssText += `margin-top: 18px; padding-top: 14px; border-top: ${LINE};`;
  const cancel = (): void => skip(migration);
  modal.show(
    { onEscape: cancel },
    createHeader('Fistful now supports transaction sync', 'Migrate your Monarch data to Fistful?'),
    ...(problem ? [createStatus(problem, 'error')] : []),
    createChecklist(
      ...(isUnknown ? [] : [[amount]]),
      ['Categories, tags, notes, splits and hidden transactions'],
      ['Encrypted on your device. Monarch stays as it is.'],
    ),
    createActions([createPlainButton('migration-skip', 'Skip', cancel)], isUnknown ? [retry] : choices),
    foot,
  );
}

async function loadOffer(migration: Migration): Promise<void> {
  showOffer(migration);
  const isLoaded = await loadAccounts(migration);
  if (!migration.modal.isOpen()) return;
  if (!isLoaded) showOffer(migration, NO_MONARCH);
  else if (findLeft(migration).length > 0) showOffer(migration);
  else {
    answerInBackground();
    migration.close();
  }
}

// ── Which accounts ──────────────────────────────────────────

function showPicker(migration: Migration, back: () => void, problem?: string): void {
  const { modal, accounts, selected, isBeforeSync, isAgain } = migration;
  const go = createButton(
    'migration-start',
    'Migrate',
    BLUE,
    handleAsync(MIGRATION_FAILED, () => {
      const job = accounts.filter(({ id }) => selected.has(id));
      return beginMigration(migration, job, (failure) => showPicker(migration, back, failure));
    }),
  );
  const update = (): void => {
    go.disabled = selected.size === 0;
    go.style.opacity = selected.size === 0 ? '0.5' : '1';
    go.textContent = selected.size === 0 ? 'Migrate' : `Migrate ${nameAccounts(selected.size)}`;
  };
  update();
  modal.show(
    { onEscape: back, isWide: true },
    ...(isAgain
      ? [createHeader('Migrate again', 'Updates what changed in Monarch. Nothing is duplicated.')]
      : [createTitle('Select accounts')]),
    ...(problem ? [createStatus(problem, 'error')] : []),
    // Those that were migrated are the ones to pick from then
    ...(isAgain
      ? createAccountPicker(accounts.filter(isMigrated), () => false, selected, update)
      : createAccountPicker(accounts, isMigrated, selected, update)),
    createActions([createPlainButton('migration-back', isBeforeSync ? 'Back' : 'Cancel', () => back())], [go]),
  );
}

// ── From the settings ───────────────────────────────────────

/** A screen with nothing but a word, a way out and maybe a way on */
function showStep({ modal, close }: Migration, text: HTMLElement[], next: HTMLElement[]): void {
  const cancel = createPlainButton('migration-cancel', 'Cancel', () => close());
  modal.show({ onEscape: close }, createTitle(TITLE), ...text, createActions([cancel], next));
}

/** Pick accounts, or go on with those that are not finished */
async function openFromSettings(migration: Migration): Promise<void> {
  showStep(migration, [createDetail('Loading your accounts')], []);
  const isLoaded = await loadAccounts(migration);
  if (!migration.modal.isOpen()) return;
  if (!isLoaded) {
    const again = handleAsync(MIGRATION_FAILED, () => openFromSettings(migration));
    showStep(
      migration,
      [createStatus(NO_MONARCH, 'error')],
      [createButton('migration-retry', 'Try again', BLUE, again)],
    );
    return;
  }
  forgetGone(migration.accounts);
  const unfinished = getUnfinished();
  if (unfinished.size === 0) {
    if (migration.isAgain) {
      migration.accounts.filter(isMigrated).forEach(({ id }) => migration.selected.add(id));
    }
    showPicker(migration, () => migration.close());
    return;
  }
  migration.isAgain = [...unfinished.values()].every(({ again }) => again);

  const goOn = (): Promise<void> =>
    beginMigration(
      migration,
      migration.accounts.filter(({ id }) => unfinished.has(id)),
      showUnlock,
    );
  /** The window opens only inside a click, and loading took the first one */
  function showUnlock(problem?: string): void {
    showStep(migration, problem ? [createStatus(problem, 'error')] : [], [
      createButton('migration-unlock', 'Use your passkey', BLUE, handleAsync(MIGRATION_FAILED, goOn)),
    ]);
  }
  if (getUploadKeys() === null) showUnlock();
  else await goOn();
}

/**
 * Show the migration, and wait until the user is through with it
 * @param from - 'again' is the settings as well, for accounts that were migrated before
 */
export function showMigration(from: 'sync' | 'settings' | 'again'): Promise<void> {
  return new Promise((resolve) => {
    const modal = openMigrationModal();
    const migration: Migration = {
      modal,
      isBeforeSync: from === 'sync',
      isAgain: from === 'again',
      accounts: [],
      selected: new Set(),
      close(message) {
        modal.close();
        if (typeof message === 'string') toast.show(message, 'info');
        resolve();
      },
    };
    runAsync(from === 'sync' ? loadOffer(migration) : openFromSettings(migration), MIGRATION_FAILED);
  });
}

/** Whether to ask. Without an answer in time, the next sync does. */
async function isMigrationOffered(): Promise<boolean> {
  if (!isFistfulEnabled() || !isSetupCopyOn() || isMigrationAnswered()) return false;
  const tooLate = new Promise<false>((resolve) => {
    setTimeout(() => resolve(false), CHECK_TIMEOUT_MS);
  });
  const answer = getFistfulConnection().then(
    (connection) => Boolean(connection?.setupOwner && connection.maySendTransactions),
    () => false,
  );
  return Promise.race([answer, tooLate]);
}

/** Ask once whether to bring the history from Monarch, and wait until that is done or skipped. No error in here reaches the sync. */
export async function offerMigrationBeforeSync(): Promise<void> {
  try {
    if (await isMigrationOffered()) await showMigration('sync');
  } catch (error) {
    debugLog('Could not offer the migration from Monarch:', error);
  }
}
