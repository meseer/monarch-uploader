/**
 * Closed accounts
 *
 * Some institutions stop listing an account once it is closed. For modular
 * integrations that set `finalSyncForMissingAccounts`, a mapped account missing
 * from the listed ones is synced one last time, so Monarch gets its closing
 * balance and transactions, and is then marked closed and left alone.
 *
 * @module services/common/accountClosure
 */

import { debugLog, getTodayLocal } from '../../core/utils';
import { ACCOUNT_STATUS } from '../../core/config';
import accountService from './accountService';

interface ListedAccounts {
  integrationId: string;
  /** Manifest `accountKeyName`: where an entry keeps its source account */
  accountKeyName: string;
  /** Every account the institution lists now */
  listed: Array<{ accountId?: string }>;
}

/** An account to sync a last time; `pendingClose` marks it closed when that works */
interface ClosingAccount {
  accountId: string;
  displayName: string;
  pendingClose: true;
  [key: string]: unknown;
}

/** Stored entries with their source account ID */
function storedEntries({ integrationId, accountKeyName }: ListedAccounts) {
  return accountService.getAccounts(integrationId).map((entry) => {
    const source = (entry[accountKeyName] ?? {}) as Record<string, unknown>;
    return { entry, source, accountId: String(source.id ?? '') };
  }).filter(({ accountId }) => accountId);
}

/**
 * Mapped, enabled accounts the institution no longer lists and that are not
 * marked closed yet.
 */
export function findAccountsToClose(params: ListedAccounts): ClosingAccount[] {
  const listedIds = new Set(params.listed.map((account) => account.accountId));
  return storedEntries(params)
    .filter(({ entry, accountId }) => !listedIds.has(accountId)
      && entry.monarchAccount
      && entry.syncEnabled !== false
      && entry.status !== ACCOUNT_STATUS.CLOSED)
    .map(({ source, accountId }) => ({
      ...source,
      accountId,
      displayName: String(source.nickname || source.name || accountId),
      pendingClose: true as const,
    }));
}

/** Clear the closed mark of accounts the institution lists again. */
export function reopenListedAccounts(params: ListedAccounts): void {
  const listedIds = new Set(params.listed.map((account) => account.accountId));
  storedEntries(params)
    .filter(({ entry, accountId }) => listedIds.has(accountId) && entry.status === ACCOUNT_STATUS.CLOSED)
    .forEach(({ accountId }) => {
      debugLog(`[${params.integrationId}] Account is listed again, no longer closed: ${accountId}`);
      accountService.updateAccountInList(params.integrationId, accountId, {
        status: ACCOUNT_STATUS.ACTIVE, closedDate: null,
      });
    });
}

/** Mark an account closed after its final sync. */
export function markAccountClosed(integrationId: string, accountId: string): void {
  const updated = accountService.updateAccountInList(integrationId, accountId, {
    status: ACCOUNT_STATUS.CLOSED, closedDate: getTodayLocal(),
  });
  debugLog(`[${integrationId}] ${updated ? 'Marked closed' : 'Could not mark closed'}: ${accountId}`);
}
