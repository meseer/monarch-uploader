/**
 * Migration Dialog
 * Copies the user's history from Monarch to Fistful: which accounts, the
 * passkey, how far it is. Before a sync it is offered once, and the settings
 * have it at any time.
 */

import { debugLog } from '../../core/utils';
import { getFistfulConnection, isFistfulEnabled } from '../../services/fistful';
import {
  answerMigration,
  getMigrated,
  getUploadKeys,
  isMigrationAnswered,
} from '../../services/fistfulUploads/uploadKeys';
import {
  getUnfinished,
  migrate,
  queueMigration,
  type AccountProgress,
  type MigrationOutcome,
} from '../../services/migration/migrate';
import { listMonarchAccounts, type MonarchHistoryAccount } from '../../services/migration/monarchAccounts';
import { isSetupCopyOn } from '../../services/setup/setupCopy';
import { newHandoverCode } from '../../services/setup/setupLock';
import { saveSetup, turnOnUploads } from '../../services/setup/setupSession';
import toast from '../toast';
import { closeWindow, createButton, createPlainButton, createStatus, openConnectWindow } from './fistfulSignIn';
import { createAccountPicker } from './migrationAccounts';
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
  openMigrationModal,
  SOFT,
} from './migrationParts';
import { POPUP_BLOCKED } from './setupDialog';

const BLUE = '#0073b1';
const CHECK_TIMEOUT_MS = 3000;
const NO_KEY = "Couldn't turn it on. Try again.";
const NO_MONARCH = "Can't reach Monarch.";
const PROBLEMS: Partial<Record<MigrationOutcome, string>> = {
  monarch: "Can't reach Monarch. Everything copied so far is saved.",
  fistful: "Can't reach Fistful. Everything copied so far is saved.",
  refused: 'Fistful refused the transactions. Turn transaction sync off and on in Settings.',
};

const sum = (accounts: MonarchHistoryAccount[]): number =>
  accounts.reduce((total, { transactions }) => total + transactions, 0);
const isMigrated = ({ id }: MonarchHistoryAccount): boolean => getMigrated().get(id)?.finished !== undefined;
const saveInBackground = (): void => {
  saveSetup().catch((error) => debugLog('Could not save the answer about the migration:', error));
};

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

type Start = 'offer' | 'select' | 'resume';

/**
 * Show the migration, and wait until the user is through with it
 * @param start - 'select' and 'resume' are for the settings, inside the click
 */
export function showMigration(start: Start): Promise<void> {
  const isBeforeSync = start === 'offer';
  return new Promise((resolve) => {
    const modal = openMigrationModal();
    const selected = new Set<string>();
    let accounts: MonarchHistoryAccount[] = [];

    function close(message?: string): void {
      modal.close();
      if (message) toast.show(message, 'info');
      resolve();
    }

    const findLeft = (): MonarchHistoryAccount[] => accounts.filter((account) => !isMigrated(account));

    // ── The offer ─────────────────────────────────────────────

    function skip(): void {
      // Not an answer while nobody could tell what there is
      if (accounts.length > 0) {
        answerMigration();
        saveInBackground();
      }
      close('Skipped. You can migrate any time in Settings.');
    }

    function showOffer(problem?: string): void {
      const left = findLeft();
      const isLoading = accounts.length === 0 && !problem;
      const amount = make('span', '', 'Counting transactions');
      if (left.length > 0) {
        amount.replaceChildren(make('strong', '', nameTransactions(sum(left))), ` from ${nameAccounts(left.length)}`);
      }
      const pick = createOutlinedButton('migration-select', 'Select accounts', () => showPicker(showOffer));
      const all = createButton('migration-start-all', 'Migrate all', BLUE, () => begin(left, showOffer));
      pick.disabled = isLoading;
      all.disabled = isLoading;
      const foot = createHint(
        'Migrate any time in Settings. For now, Fistful only stores your transactions. The rest of its features are being built.',
      );
      foot.style.cssText += `margin-top: 18px; padding-top: 14px; border-top: ${LINE};`;
      const isUnknown = accounts.length === 0 && problem !== undefined;
      modal.show(
        { onEscape: skip },
        createHeader('Fistful now supports transaction sync', 'Migrate your Monarch data to Fistful?'),
        ...(problem ? [createStatus(problem, 'error')] : []),
        createChecklist(
          ...(isUnknown ? [] : [[amount]]),
          ['Categories, tags, notes, splits and hidden transactions'],
          ['Encrypted on your device. Monarch stays as it is.'],
        ),
        createActions(
          [createPlainButton('migration-skip', 'Skip', skip)],
          isUnknown ? [createButton('migration-retry', 'Try again', BLUE, loadForOffer)] : [pick, all],
        ),
        foot,
      );
    }

    async function loadForOffer(): Promise<void> {
      showOffer();
      try {
        accounts = await listMonarchAccounts();
      } catch (error) {
        debugLog('Could not list the accounts in Monarch:', error);
        showOffer(NO_MONARCH);
        return;
      }
      if (findLeft().length > 0) showOffer();
      else {
        answerMigration();
        close();
      }
    }

    // ── Which accounts ────────────────────────────────────────

    function showPicker(back: () => void, problem?: string): void {
      const go = createButton('migration-start', 'Migrate', BLUE, () =>
        begin(
          accounts.filter(({ id }) => selected.has(id)),
          (failure) => showPicker(back, failure),
        ),
      );
      const update = (): void => {
        go.disabled = selected.size === 0;
        go.style.opacity = selected.size === 0 ? '0.5' : '1';
        go.textContent = selected.size === 0 ? 'Migrate' : `Migrate ${nameAccounts(selected.size)}`;
      };
      update();
      modal.show(
        { onEscape: back, isWide: true },
        createTitle('Select accounts'),
        ...(problem ? [createStatus(problem, 'error')] : []),
        ...createAccountPicker(accounts, isMigrated, selected, update),
        createHint('History only: new transactions keep going to Monarch only.'),
        createActions([createPlainButton('migration-back', isBeforeSync ? 'Back' : 'Cancel', back)], [go]),
      );
    }

    // ── From the settings ─────────────────────────────────────

    const showWait = (title: string, detail: string): void =>
      modal.show(
        { onEscape: close },
        createTitle(title),
        createDetail(detail),
        createActions([], [createPlainButton('migration-cancel', 'Cancel', () => close())]),
      );

    const showUnreachable = (retry: () => Promise<void>): void =>
      modal.show(
        { onEscape: close },
        createTitle('Migrate from Monarch'),
        createStatus(NO_MONARCH, 'error'),
        createActions(
          [createPlainButton('migration-cancel', 'Cancel', () => close())],
          [createButton('migration-retry', 'Try again', BLUE, retry)],
        ),
      );

    /** @returns Whether they are there, and the user still waits */
    async function loadForSettings(retry: () => Promise<void>): Promise<boolean> {
      showWait('Migrate from Monarch', 'Loading your accounts');
      try {
        accounts = await listMonarchAccounts();
      } catch (error) {
        debugLog('Could not list the accounts in Monarch:', error);
        if (document.getElementById('migration-overlay')) showUnreachable(retry);
        return false;
      }
      return document.getElementById('migration-overlay') !== null;
    }

    async function selectFromSettings(): Promise<void> {
      if (await loadForSettings(selectFromSettings)) showPicker(() => close());
    }

    async function resume(): Promise<void> {
      if (!(await loadForSettings(resume))) return;
      const unfinished = getUnfinished();
      await begin(
        accounts.filter(({ id }) => unfinished.has(id)),
        (problem) => (problem ? showUnlock(problem) : close()),
      );
    }

    /** The window opens only inside a click */
    function showUnlock(problem?: string): void {
      modal.show(
        { onEscape: close },
        createTitle('Migrate from Monarch'),
        ...(problem ? [createStatus(problem, 'error')] : []),
        createActions(
          [createPlainButton('migration-cancel', 'Cancel', () => close())],
          [createButton('migration-unlock', 'Use your passkey', BLUE, resume)],
        ),
      );
    }

    // ── The passkey ───────────────────────────────────────────

    /** Must run inside the click, unless transactions go to Fistful already */
    async function begin(job: MonarchHistoryAccount[], back: (problem?: string) => void): Promise<void> {
      if (getUploadKeys() === null && !(await getKeys(job, back))) return;
      const keys = getUploadKeys();
      if (!keys) return;
      answerMigration();
      queueMigration(job, keys.household);
      await run(job);
    }

    async function getKeys(job: MonarchHistoryAccount[], back: (problem?: string) => void): Promise<boolean> {
      const code = newHandoverCode();
      const keyWindow = openConnectWindow(code, 'uploads');
      if (!keyWindow) {
        toast.show(POPUP_BLOCKED, 'error', 5000);
        back();
        return false;
      }
      const wait = new AbortController();
      const cancel = (): void => wait.abort();
      const logo = createLogoProgress(72);
      const actions = createActions([], [createPlainButton('migration-passkey-cancel', 'Cancel', cancel)]);
      actions.style.justifyContent = 'center';
      actions.firstElementChild?.remove();
      modal.show(
        { onEscape: cancel },
        make(
          'div',
          'display: grid; justify-items: center; gap: 12px; padding-top: 12px; text-align: center;',
          logo.element,
          make(
            'div',
            '',
            createTitle('Finish in the Fistful window'),
            createDetail(`Use your passkey to encrypt ${nameAccounts(job.length)}.`),
          ),
        ),
        actions,
      );
      const isOn = await turnOnUploads(code, wait.signal);
      if (isOn) closeWindow(keyWindow);
      else back(wait.signal.aborted ? undefined : NO_KEY);
      return isOn;
    }

    // ── Under way ─────────────────────────────────────────────

    async function run(job: MonarchHistoryAccount[]): Promise<void> {
      const total = sum(job);
      const stop = new AbortController();
      const logo = createLogoProgress(108);
      const percent = make(
        'div',
        'font-size: 36px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums;',
      );
      percent.id = 'migration-percent';
      const count = createDetail('', 'migration-progress');
      count.style.fontVariantNumeric = 'tabular-nums';
      const figures = make(
        'div',
        'display: flex; align-items: center; gap: 22px; margin: 20px 0 16px 0;',
        logo.element,
        make('div', 'min-width: 0;', percent, count),
      );
      let list: ReturnType<typeof createProgressList> | undefined;

      function update(progress: AccountProgress[]): void {
        list ??= createProgressList(progress);
        const copied = progress.reduce((all, one) => all + Math.min(one.copied, one.account.transactions), 0);
        const part = total > 0 ? copied / total : 0;
        percent.textContent = `${Math.floor(part * 100)}%`;
        count.textContent = `${formatCount(copied)} of ${nameTransactions(total)}`;
        logo.fill(part);
        if (!list.element.isConnected) showRunning(list.element);
        list.update();
      }

      function showRunning(rows: HTMLElement): void {
        const pause = createOutlinedButton('migration-pause', 'Pause', () => {
          pause.disabled = true;
          pause.textContent = 'Pausing';
          stop.abort();
        });
        modal.show(
          { onEscape: () => {} },
          createTitle('Migrating from Monarch'),
          figures,
          rows,
          createHint('Keep this page open. If it closes, you can resume in Settings.'),
          createActions([], [pause]),
        );
      }

      const progress = migrate(job, stop.signal, update, saveSetup);
      const outcome = await progress;
      if (outcome === 'done') {
        showDone(job);
        return;
      }
      const problem = PROBLEMS[outcome];
      const later = (): void => close('Paused. Resume in Settings.');
      modal.show(
        { onEscape: later },
        createTitle('Migration paused'),
        ...(problem ? [createStatus(problem, 'error')] : []),
        figures,
        ...(list ? [(list as ReturnType<typeof createProgressList>).element] : []),
        createHint('Resume here, or any time in Settings.'),
        createActions(
          [createPlainButton('migration-later', 'Continue later', later)],
          [createButton('migration-resume', problem ? 'Try again' : 'Resume', BLUE, () => run(job))],
        ),
      );
    }

    function showDone(job: MonarchHistoryAccount[]): void {
      const left = findLeft().length;
      const files = job.reduce((all, { id }) => all + (getMigrated().get(id)?.attachments ?? 0), 0);
      modal.show(
        { onEscape: close },
        createHeader('Migration complete', `${nameTransactions(sum(job))} from ${nameAccounts(job.length)}`),
        createChecklist(
          ['Categories, tags, notes and splits are in Fistful.'],
          ['New uploads go to both Monarch and Fistful.'],
        ),
        ...(files > 0
          ? [
              createHint(
                `${formatCount(files)} attachment${files === 1 ? ' stays' : 's stay'} in Monarch. Fistful can't store files yet.`,
              ),
            ]
          : []),
        ...(left > 0 ? [createHint(`${nameAccounts(left)} left. Migrate more any time in Settings.`)] : []),
        createActions(
          [],
          [createButton('migration-finish', isBeforeSync ? 'Continue to sync' : 'Done', BLUE, () => close())],
        ),
      );
    }

    if (start === 'offer') void loadForOffer();
    else if (start === 'select') void selectFromSettings();
    else if (getUploadKeys() === null) showUnlock();
    else void resume();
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
    if (await isMigrationOffered()) await showMigration('offer');
  } catch (error) {
    debugLog('Could not offer the migration from Monarch:', error);
  }
}
