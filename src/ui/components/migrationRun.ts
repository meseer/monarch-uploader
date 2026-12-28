/**
 * Migration Run
 * From the passkey to the summary: the part of the migration that copies
 */

import { getMigrated, getUploadKeys, answerMigration } from '../../services/fistfulUploads/uploadKeys';
import {
  getProgress,
  migrate,
  queueMigration,
  type AccountProgress,
  type MigrationOutcome,
} from '../../services/migration/migrate';
import type { MonarchHistoryAccount } from '../../services/migration/monarchAccounts';
import { newHandoverCode } from '../../services/setup/setupLock';
import { saveSetup, turnOnUploads } from '../../services/setup/setupSession';
import { handleAsync } from '../handleAsync';
import toast from '../toast';
import { closeWindow, createButton, createPlainButton, createStatus, openConnectWindow } from './fistfulSignIn';
import {
  createActions,
  createChecklist,
  createDetail,
  createHeader,
  createHint,
  createLogoProgress,
  createOutlinedButton,
  createTick,
  createTitle,
  formatCount,
  LINE,
  make,
  nameAccounts,
  nameTransactions,
  SOFT,
  type MigrationModal,
} from './migrationParts';
import { POPUP_BLOCKED } from './setupDialog';

const BLUE = '#0073b1';
export const MIGRATION_FAILED = 'Could not migrate from Monarch';
const NO_KEY = "Couldn't turn it on. Try again.";
const PROBLEMS: Partial<Record<MigrationOutcome, string>> = {
  monarch: "Can't reach Monarch. Everything copied so far is saved.",
  fistful: "Can't reach Fistful. Everything copied so far is saved.",
  refused: 'Fistful refused the transactions. Turn transaction sync off and on in Settings.',
};

/** What all screens share */
export interface Migration {
  modal: MigrationModal;
  isBeforeSync: boolean;
  /** Every account in Monarch, once it is loaded */
  accounts: MonarchHistoryAccount[];
  /** Ids */
  selected: Set<string>;
  /** End it, with a word about it */
  close(message?: string): void;
}

export const countTransactions = (accounts: MonarchHistoryAccount[]): number =>
  accounts.reduce((total, { transactions }) => total + transactions, 0);
export const isMigrated = ({ id }: MonarchHistoryAccount): boolean => getMigrated().get(id)?.finished !== undefined;
export const findLeft = ({ accounts }: Migration): MonarchHistoryAccount[] =>
  accounts.filter((account) => !isMigrated(account));

// ── The passkey ─────────────────────────────────────────────

type Back = (problem?: string) => void;

/**
 * Copy these accounts. Must run inside the click, unless transactions go to Fistful already.
 * @param back - Shows the screen before again
 */
export async function beginMigration(migration: Migration, job: MonarchHistoryAccount[], back: Back): Promise<void> {
  if (getUploadKeys() === null && !(await getKeys(migration, job, back))) return;
  const household = getUploadKeys()?.household;
  if (!household) return;
  answerMigration();
  queueMigration(job, household);
  await run(migration, job);
}

async function getKeys({ modal }: Migration, job: MonarchHistoryAccount[], back: Back): Promise<boolean> {
  const code = newHandoverCode();
  const keyWindow = openConnectWindow(code, 'uploads');
  if (!keyWindow) {
    toast.show(POPUP_BLOCKED, 'error', 5000);
    back();
    return false;
  }
  const wait = new AbortController();
  const cancel = (): void => wait.abort();
  modal.show(
    { onEscape: cancel },
    make(
      'div',
      'display: grid; justify-items: center; gap: 12px; padding-top: 12px; text-align: center;',
      createLogoProgress(72).element,
      make(
        'div',
        '',
        createTitle('Finish in the Fistful window'),
        createDetail(`Use your passkey to encrypt ${nameAccounts(job.length)}.`),
      ),
      createPlainButton('migration-passkey-cancel', 'Cancel', cancel),
    ),
  );
  const isOn = await turnOnUploads(code, wait.signal);
  if (isOn) closeWindow(keyWindow);
  else back(wait.signal.aborted ? undefined : NO_KEY);
  return isOn;
}

// ── Under way ───────────────────────────────────────────────

/** One line per account: done, under way, or waiting */
function createProgressList(progress: AccountProgress[]): { element: HTMLElement; update(): void } {
  const rows = progress.map(({ account }) => {
    const mark = make('span', 'display: grid; place-items: center; flex-shrink: 0; width: 18px;');
    const count = make('span', `margin-left: auto; font-size: 13px; font-variant-numeric: tabular-nums; ${SOFT}`);
    const row = make(
      'li',
      'display: flex; align-items: center; gap: 12px; min-height: 40px; margin: 0;',
      mark,
      make('span', 'min-width: 0;', `${account.institution} ${account.name}`),
      count,
    );
    return { row, mark, count };
  });
  const element = make(
    'ul',
    `list-style: none; margin: 0; padding: 0; flex: 0 1 auto; min-height: 84px; max-height: 236px; overflow: auto; border-top: ${LINE}; border-bottom: ${LINE};`,
    ...rows.map(({ row }) => row),
  );
  element.id = 'migration-list';
  let current = -1;
  return {
    element,
    update() {
      const now = progress.findIndex(({ isFinished }) => !isFinished);
      progress.forEach(({ account, copied, isFinished }, index) => {
        const { mark, count } = rows[index];
        const color = index === now ? '#f5b700' : 'var(--mu-border, #ddd)';
        const size = index === now ? 12 : 8;
        mark.replaceChildren(
          isFinished
            ? createTick()
            : make('span', `width: ${size}px; height: ${size}px; border-radius: 50%; background: ${color};`),
        );
        if (isFinished) count.textContent = formatCount(account.transactions);
        else count.textContent = index === now ? `${formatCount(copied)} of ${formatCount(account.transactions)}` : '';
      });
      if (now === current || now < 0) return;
      current = now;
      element.scrollTop = rows[now].row.offsetTop - element.offsetTop - 80;
    },
  };
}

/** The logo that fills up, with the figures beside it, and the accounts under it */
function createProgressView(progress: AccountProgress[]): { elements: HTMLElement[]; update(): void } {
  const total = countTransactions(progress.map(({ account }) => account));
  const logo = createLogoProgress(108);
  const percent = make('div', 'font-size: 36px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums;');
  percent.id = 'migration-percent';
  const count = createDetail('', 'migration-progress');
  count.style.fontVariantNumeric = 'tabular-nums';
  const figures = make(
    'div',
    'display: flex; align-items: center; gap: 22px; margin: 20px 0 16px 0;',
    logo.element,
    make('div', 'min-width: 0;', percent, count),
  );
  const list = createProgressList(progress);
  return {
    elements: [figures, list.element],
    update() {
      const copied = progress.reduce((sum, one) => sum + Math.min(one.copied, one.account.transactions), 0);
      const part = total > 0 ? copied / total : 0;
      percent.textContent = `${Math.floor(part * 100)}%`;
      count.textContent = `${formatCount(copied)} of ${nameTransactions(total)}`;
      logo.fill(part);
      list.update();
    },
  };
}

async function run(migration: Migration, job: MonarchHistoryAccount[]): Promise<void> {
  const { modal } = migration;
  const progress = getProgress(job);
  const view = createProgressView(progress);
  const stop = new AbortController();
  const pause = createOutlinedButton('migration-pause', 'Pause', () => {
    pause.disabled = true;
    pause.textContent = 'Pausing';
    stop.abort();
  });
  // Before anything starts, so that nothing of the screen before can be pressed any more
  modal.show(
    { onEscape: () => {} },
    createTitle('Migrating from Monarch'),
    ...view.elements,
    createHint('Keep this page open. If it closes, you can resume in Settings.'),
    createActions([], [pause]),
  );
  view.update();

  const outcome = await migrate(progress, stop.signal, view.update, saveSetup);
  if (outcome === 'done') {
    showDone(migration, job);
    return;
  }
  const problem = PROBLEMS[outcome];
  const later = (): void => migration.close('Paused. Resume in Settings.');
  const again = handleAsync(MIGRATION_FAILED, () => run(migration, job));
  modal.show(
    { onEscape: later },
    createTitle('Migration paused'),
    ...(problem ? [createStatus(problem, 'error')] : []),
    ...view.elements,
    createHint('Resume here, or any time in Settings.'),
    createActions(
      [createPlainButton('migration-later', 'Continue later', later)],
      [createButton('migration-resume', problem ? 'Try again' : 'Resume', BLUE, again)],
    ),
  );
}

// ── The summary ─────────────────────────────────────────────

function showDone(migration: Migration, job: MonarchHistoryAccount[]): void {
  const { modal, isBeforeSync, close } = migration;
  const left = findLeft(migration).length;
  const files = job.reduce((sum, { id }) => sum + (getMigrated().get(id)?.attachments ?? 0), 0);
  const stay = `attachment${files === 1 ? ' stays' : 's stay'}`;
  modal.show(
    { onEscape: close },
    createHeader('Migration complete', `${nameTransactions(countTransactions(job))} from ${nameAccounts(job.length)}`),
    createChecklist(
      ['Categories, tags, notes and splits are in Fistful.'],
      ['New uploads go to both Monarch and Fistful.'],
    ),
    ...(files > 0 ? [createHint(`${formatCount(files)} ${stay} in Monarch. Fistful can't store files yet.`)] : []),
    ...(left > 0 ? [createHint(`${nameAccounts(left)} left. Migrate more any time in Settings.`)] : []),
    createActions(
      [],
      [createButton('migration-finish', isBeforeSync ? 'Continue to sync' : 'Done', BLUE, () => close())],
    ),
  );
}
