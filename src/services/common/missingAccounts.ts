/**
 * Missing accounts
 *
 * Some institutions stop listing an account for more reasons than closing it
 * (another sponsor is selected, a plan was transferred). For integrations with
 * a `describeMissingAccounts` hook, the user is asked which of the missing
 * accounts are closed and when; those are closed in the uploader and, if
 * wanted, in Monarch. The others are left alone and asked about next time.
 *
 * Institutions where "not listed" always means "closed" use
 * `finalSyncForMissingAccounts` instead (accountClosure.ts).
 *
 * @module services/common/missingAccounts
 */

import { ACCOUNT_STATUS } from '../../core/config';
import stateManager from '../../core/state';
import { debugLog } from '../../core/utils';
import monarchApi from '../../api/monarch';
import toast from '../../ui/toast';
import { showBusyOverlay } from '../../ui/components/busyOverlay';
import { showClosedAccountsDialog } from '../../ui/components/closedAccountsDialog';
import type { MissingAccountsPrompt } from '../../integrations/types';
import { findAccountsToClose, reopenListedAccounts } from './accountClosure';
import accountService from './accountService';
import { generateBalanceCSV } from './balanceUpload';

interface CloseOptions {
  closeInMonarch: boolean;
  closedDate: string;
}

type CloseOutcome =
  /** Closed in Monarch and in the uploader */
  | { status: 'closed' }
  /** Closed in the uploader only, as asked */
  | { status: 'closedLocally' }
  /** Closed in the uploader; Monarch no longer has the account */
  | { status: 'notInMonarch' }
  /** Monarch refused: left open, so the next upload asks again */
  | { status: 'failed'; error: string };

interface MissingAccountsParams {
  integrationId: string;
  accountKeyName: string;
  /** Every account the institution lists now */
  listed: Array<{ accountId?: string }>;
  describe: () => Promise<MissingAccountsPrompt>;
}

function markClosed(integrationId: string, accountId: string, closedDate: string, fields: Record<string, unknown> = {}): void {
  accountService.updateAccountInList(integrationId, accountId, {
    status: ACCOUNT_STATUS.CLOSED, closedDate, syncEnabled: false, ...fields,
  });
}

/** Set the account's balance to zero on its closing day. Closing it matters more, so a failure is only logged. */
async function uploadZeroBalance(accountId: string, name: string, monarchAccountId: string, date: string): Promise<void> {
  try {
    stateManager.setAccount(accountId, name);
    await monarchApi.uploadBalance(monarchAccountId, generateBalanceCSV(0, name.replace(/"/g, '""'), date), date, date);
  } catch (error) {
    debugLog('[missingAccounts] Could not upload the zero balance, closing the account anyway:', error);
  }
}

/** Close one account in Monarch (if wanted) and in the uploader. */
export async function closeMissingAccount(
  integrationId: string,
  { accountId, displayName }: { accountId: string; displayName: string },
  { closeInMonarch, closedDate }: CloseOptions,
): Promise<CloseOutcome> {
  const monarchAccount = accountService.getMonarchAccountMapping(integrationId, accountId) as Record<string, unknown> | null;
  const monarchAccountId = monarchAccount?.id as string | undefined;
  if (!closeInMonarch || !monarchAccountId) {
    markClosed(integrationId, accountId, closedDate);
    return { status: 'closedLocally' };
  }

  await uploadZeroBalance(accountId, displayName, monarchAccountId, closedDate);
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
    debugLog('[missingAccounts] Closing in Monarch failed:', message);
    if (/not found|does not exist/i.test(message)) {
      markClosed(integrationId, accountId, closedDate);
      return { status: 'notInMonarch' };
    }
    return { status: 'failed', error: message };
  }
}

/** Tell the user what happened to the accounts they chose to close. */
function reportOutcomes(outcomes: CloseOutcome[]): void {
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

/**
 * Ask about mapped accounts the institution no longer lists, and close the ones
 * the user picks. Accounts listed again lose their closed mark.
 *
 * @returns Whether there was anything to ask about
 */
export async function handleMissingAccounts({
  integrationId, accountKeyName, listed, describe,
}: MissingAccountsParams): Promise<boolean> {
  const source = { integrationId, accountKeyName, listed };
  reopenListedAccounts(source);
  const missing = findAccountsToClose(source);
  if (missing.length === 0) return false;

  const { defaultClosedDate, ...prompt } = await describe();
  const answer = await showClosedAccountsDialog({
    ...prompt,
    defaultClosedDate,
    defaultCloseInMonarch: true,
    accounts: missing.map(({ accountId, displayName }) => {
      const stored = accountService.getAccountData(integrationId, accountId);
      return {
        id: accountId,
        name: displayName,
        monarchAccountName: (stored?.monarchAccount as { displayName?: string } | null)?.displayName ?? null,
        lastSyncDate: stored?.lastSyncDate as string | undefined,
      };
    }),
  });
  const selected = answer.confirmed
    ? missing.filter(({ accountId }) => answer.selectedAccountIds.includes(accountId))
    : [];
  if (selected.length === 0) return true;

  const busy = showBusyOverlay(`Closing ${selected.length} account(s)...`);
  try {
    const outcomes: CloseOutcome[] = [];
    for (const account of selected) outcomes.push(await closeMissingAccount(integrationId, account, answer));
    reportOutcomes(outcomes);
  } finally {
    busy.close();
  }
  return true;
}
