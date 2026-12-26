/**
 * Account closure
 *
 * Institutions stop listing an account, or list it as closed, once it is
 * closed. What happens then is up to the manifest's `accountClosure` policy:
 * whether to ask the user, to sync the account one last time, and to offer
 * closing it in Monarch as well.
 *
 * `planClosures` runs before the sync and decides which accounts to close;
 * `syncAccountsTogether` then runs the final sync and calls `closeAccount`.
 *
 * @module services/common/accountClosure
 */

import { ACCOUNT_STATUS } from '../../core/config';
import stateManager from '../../core/state';
import { debugLog, getTodayLocal } from '../../core/utils';
import monarchApi from '../../api/monarch';
import toast from '../../ui/toast';
import { showClosedAccountsDialog } from '../../ui/components/closedAccountsDialog';
import type { AccountClosurePolicy, MissingAccountsPrompt } from '../../integrations/types';
import accountService from './accountService';
import { generateBalanceHistoryCSV } from './balanceUpload';

/** Progress-dialog step that closes an account */
export const CLOSE_STEP = { key: 'closeAccount', name: 'Close account' };

const DAY_MS = 86400000;

interface UnlistedAccount {
  accountId: string;
  displayName: string;
  [key: string]: unknown;
}

/** How to close an account */
export interface ClosureDecision {
  closeInMonarch: boolean;
  closedDate: string;
  /** Sync it once more first; it is only closed when that works */
  finalSync: boolean;
}

export interface ClosingAccount extends UnlistedAccount {
  closure: ClosureDecision;
}

export interface ClosurePlan {
  closing: ClosingAccount[];
  /** Not listed, but the user did not say they are closed; asked about again next time */
  keptOpen: UnlistedAccount[];
}

export type CloseOutcome =
  /** Closed in Monarch and in the uploader */
  | { status: 'closed' }
  /** Closed in the uploader only, as asked */
  | { status: 'closedLocally' }
  /** Closed in the uploader; Monarch no longer has the account */
  | { status: 'notInMonarch' }
  /** Monarch refused: left open, so the next upload asks again */
  | { status: 'failed'; error: string };

interface PlanParams {
  integrationId: string;
  displayName: string;
  /** Manifest `accountKeyName`: where an entry keeps its source account */
  accountKeyName: string;
  policy: AccountClosurePolicy;
  /** Every open account the institution lists now, freshly loaded */
  listed: Array<{ accountId?: string }>;
  /** The integration's own wording and closing date, if it has any */
  describe?: () => Promise<MissingAccountsPrompt>;
}

/** Stored entries with their source account */
function storedEntries(integrationId: string, accountKeyName: string) {
  return accountService
    .getAccounts(integrationId)
    .map((entry) => {
      const source = (entry[accountKeyName] ?? {}) as Record<string, unknown>;
      const accountId = String(source.id ?? '');
      return { entry, source, accountId, displayName: String(source.nickname || source.name || accountId) };
    })
    .filter(({ accountId }) => accountId);
}

/** Resume accounts that are listed again: closing one had turned its sync off. */
function reopenListedAccounts({ integrationId, accountKeyName, listed }: PlanParams): void {
  const listedIds = new Set(listed.map((account) => account.accountId));
  const reopened = storedEntries(integrationId, accountKeyName).filter(
    ({ entry, accountId }) => listedIds.has(accountId) && entry.status === ACCOUNT_STATUS.CLOSED,
  );
  for (const { accountId } of reopened) {
    debugLog(`[${integrationId}] Account is listed again, no longer closed: ${accountId}`);
    accountService.updateAccountInList(integrationId, accountId, {
      status: ACCOUNT_STATUS.ACTIVE,
      closedDate: null,
      syncEnabled: true,
    });
  }
  const closedInMonarch = reopened.filter(
    ({ entry }) => (entry.monarchAccount as { deactivatedAt?: string } | null)?.deactivatedAt,
  );
  if (closedInMonarch.length > 0) {
    toast.show(
      `Open again: ${closedInMonarch.map((account) => account.displayName).join(', ')}. Reopen in Monarch too.`,
      'warning',
    );
  }
}

/** Mapped, enabled accounts that are not listed and not marked closed yet. */
function findUnlistedAccounts({ integrationId, accountKeyName, listed }: PlanParams): UnlistedAccount[] {
  const listedIds = new Set(listed.map((account) => account.accountId));
  return storedEntries(integrationId, accountKeyName)
    .filter(
      ({ entry, accountId }) =>
        !listedIds.has(accountId) &&
        entry.monarchAccount &&
        entry.syncEnabled !== false &&
        entry.status !== ACCOUNT_STATUS.CLOSED,
    )
    .map(({ source, accountId, displayName }) => ({ ...source, accountId, displayName }));
}

function defaultPrompt({ displayName, policy }: PlanParams): MissingAccountsPrompt {
  return {
    title: `Closed ${displayName} Accounts?`,
    description: `${displayName} no longer lists these accounts. Select the ones that are closed.${
      policy.finalSync ? ' They are synced one last time first.' : ''
    }`,
    defaultClosedDate: getTodayLocal(),
  };
}

async function askWhichAreClosed(params: PlanParams, unlisted: UnlistedAccount[]) {
  const prompt = params.describe ? await params.describe() : defaultPrompt(params);
  return showClosedAccountsDialog({
    ...prompt,
    offerCloseInMonarch: params.policy.closeInMonarch === 'offer',
    accounts: unlisted.map(({ accountId, displayName }) => {
      const stored = accountService.getAccountData(params.integrationId, accountId);
      return {
        id: accountId,
        name: displayName,
        monarchAccountName: (stored?.monarchAccount as { displayName?: string } | null)?.displayName ?? null,
        lastSyncDate: stored?.lastSyncDate as string | undefined,
      };
    }),
  });
}

/**
 * Decide what happens to mapped accounts the institution no longer lists, and
 * resume closed accounts that are listed again.
 *
 * Without `confirm` they are all closed, unless nothing is listed at all: that
 * is more likely a problem than every account closing, so the user is asked.
 */
export async function planClosures(params: PlanParams): Promise<ClosurePlan> {
  reopenListedAccounts(params);
  const unlisted = findUnlistedAccounts(params);
  if (unlisted.length === 0) return { closing: [], keptOpen: [] };

  const { finalSync, confirm } = params.policy;
  if (!confirm && params.listed.length > 0) {
    const closure = { closeInMonarch: false, closedDate: getTodayLocal(), finalSync };
    return { closing: unlisted.map((account) => ({ ...account, closure })), keptOpen: [] };
  }

  const answer = await askWhichAreClosed(params, unlisted);
  const selectedIds = new Set(answer.confirmed ? answer.selectedAccountIds : []);
  const closure = { closeInMonarch: answer.closeInMonarch, closedDate: answer.closedDate, finalSync };
  return {
    closing: unlisted.filter(({ accountId }) => selectedIds.has(accountId)).map((account) => ({ ...account, closure })),
    keptOpen: unlisted.filter(({ accountId }) => !selectedIds.has(accountId)),
  };
}

/** Whether the integration has stored accounts and all of them are closed. */
export function areAllAccountsClosed(integrationId: string): boolean {
  const entries = accountService.getAccounts(integrationId);
  return entries.length > 0 && entries.every((entry) => entry.status === ACCOUNT_STATUS.CLOSED);
}

function markClosed(
  integrationId: string,
  accountId: string,
  closedDate: string,
  fields: Record<string, unknown> = {},
): void {
  accountService.updateAccountInList(integrationId, accountId, {
    status: ACCOUNT_STATUS.CLOSED,
    closedDate,
    syncEnabled: false,
    ...fields,
  });
}

/** Zero on the closing day, and on every day until today where a final sync may have uploaded a balance. */
function zeroBalances({ closedDate, finalSync }: ClosureDecision) {
  const balances = [{ date: closedDate, amount: 0 }];
  if (!finalSync) return balances;
  const today = getTodayLocal();
  let time = Date.parse(closedDate);
  while (balances[balances.length - 1].date < today) {
    time += DAY_MS;
    balances.push({ date: new Date(time).toISOString().slice(0, 10), amount: 0 });
  }
  return balances;
}

/** Closing the account matters more than its zero balance, so a failure is only logged. */
async function uploadZeroBalance(account: ClosingAccount, monarchAccountId: string): Promise<void> {
  try {
    stateManager.setAccount(account.accountId, account.displayName);
    const balances = zeroBalances(account.closure);
    const csv = generateBalanceHistoryCSV(balances, account.displayName.replace(/"/g, '""'));
    await monarchApi.uploadBalance(monarchAccountId, csv, balances[0].date, balances[balances.length - 1].date);
  } catch (error) {
    debugLog('[accountClosure] Could not upload the zero balance, closing the account anyway:', error);
  }
}

/** Close an account in Monarch (if wanted) and in the uploader. */
export async function closeAccount(integrationId: string, account: ClosingAccount): Promise<CloseOutcome> {
  const {
    accountId,
    closure: { closeInMonarch, closedDate },
  } = account;
  const monarchAccount = accountService.getMonarchAccountMapping(integrationId, accountId) as Record<
    string,
    unknown
  > | null;
  const monarchAccountId = monarchAccount?.id as string | undefined;
  if (!closeInMonarch || !monarchAccountId) {
    markClosed(integrationId, accountId, closedDate);
    return { status: 'closedLocally' };
  }

  await uploadZeroBalance(account, monarchAccountId);
  try {
    const closed = await monarchApi.closeAccount(monarchAccountId, closedDate);
    markClosed(integrationId, accountId, closedDate, {
      lastSyncBalance: 0,
      lastSyncBalanceDate: closedDate,
      monarchAccount: { ...monarchAccount, currentBalance: 0, deactivatedAt: closed.deactivatedAt },
    });
    return { status: 'closed' };
  } catch (error) {
    const message = (error as Error).message || String(error);
    debugLog('[accountClosure] Closing in Monarch failed:', message);
    if (/not found|does not exist/i.test(message)) {
      markClosed(integrationId, accountId, closedDate);
      return { status: 'notInMonarch' };
    }
    return { status: 'failed', error: message };
  }
}

/** Close an account and show it on its `CLOSE_STEP`. */
export async function closeAccountWithProgress(
  integrationId: string,
  account: ClosingAccount,
  updateStepStatus: (
    accountId: string,
    step: string,
    status: 'processing' | 'success' | 'error',
    message: string,
  ) => void,
): Promise<CloseOutcome> {
  const { accountId, closure } = account;
  updateStepStatus(
    accountId,
    CLOSE_STEP.key,
    'processing',
    closure.closeInMonarch ? 'Closing in Monarch...' : 'Marking closed...',
  );
  const outcome = await closeAccount(integrationId, account);
  if (outcome.status === 'failed') {
    updateStepStatus(accountId, CLOSE_STEP.key, 'error', outcome.error);
  } else {
    updateStepStatus(
      accountId,
      CLOSE_STEP.key,
      'success',
      {
        closed: `Closed (${closure.closedDate})`,
        closedLocally: `Closed in uploader (${closure.closedDate})`,
        notInMonarch: 'Closed in uploader (not in Monarch)',
      }[outcome.status],
    );
  }
  return outcome;
}

/** Tell the user what happened to the accounts that were to be closed. */
export function reportClosures(outcomes: CloseOutcome[]): void {
  if (outcomes.length === 0) return;
  const count = (status: CloseOutcome['status']) => outcomes.filter((outcome) => outcome.status === status).length;
  const failure = outcomes.find((outcome) => outcome.status === 'failed');
  const closed = outcomes.length - count('failed');

  if (failure?.status === 'failed' && closed === 0) {
    toast.show(`Failed to close selected account(s) in Monarch: ${failure.error}`, 'error');
  } else if (failure || count('notInMonarch') > 0) {
    const parts = [`Closed ${closed} account(s) in uploader`];
    if (count('notInMonarch') > 0) parts.push(`${count('notInMonarch')} already missing from Monarch`);
    if (failure) parts.push(`${count('failed')} failed in Monarch (kept open to retry)`);
    toast.show(parts.join('; '), 'warning');
  } else if (count('closed') > 0) {
    toast.show(`Closed ${closed} account(s) in Monarch ($0 balance) and uploader`, 'info');
  } else {
    toast.show(`Marked ${closed} account(s) as closed in uploader`, 'info');
  }
}
