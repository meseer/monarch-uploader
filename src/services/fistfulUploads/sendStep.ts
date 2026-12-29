/**
 * Send Step
 *
 * The step of a sync that sends an account's transactions to Fistful, in
 * addition to Monarch. Nothing in here ever reaches the sync to Monarch.
 */

import { FistfulRefusedError } from '../../api/fistfulSetup';
import { debugLog } from '../../core/utils';
import type { BankFactsReader } from './bankFacts';
import { sendAccount } from './sendAccount';
import { isFollowed, sendMonarchSide } from '../migration/followMonarch';
import { MONARCH } from '../migration/monarchAccounts';
import { getFirstMonth, getUploadKeys } from './uploadKeys';

export const FISTFUL_STEP = { key: 'fistful', name: 'Fistful upload' };

type UpdateStep = (
  accountId: string,
  step: string,
  status: 'processing' | 'success' | 'error',
  message: string,
) => void;

/** Whether the user turned it on, and this institution can do it */
export const isSentToFistful = (reader: BankFactsReader | null | undefined): boolean =>
  Boolean(reader) && getUploadKeys() !== null;

const PROBLEMS: Record<string, string> = {
  key_changed: 'Your encryption key has changed. Turn transaction sync off and on in the settings.',
  not_allowed: 'Transaction sync is not available for your account.',
  signed_out: 'Sign in to Fistful in the settings.',
  version_retired: 'Update Monarch Uploader to use Fistful.',
};

const describeProblem = (error: Error): string =>
  (error instanceof FistfulRefusedError && PROBLEMS[error.type]) || `${error.message}\nWill retry on the next sync`;

/**
 * Send one account, and show how it goes. Never throws.
 * @param account - With what the sync knows of it
 * @param monarchId - Where the sync uploads it to
 */
export async function sendAccountWithProgress(
  reader: BankFactsReader,
  api: unknown,
  { accountId, ...known }: { accountId: string; [field: string]: unknown },
  displayName: string,
  updateStep: UpdateStep,
  monarchId?: string,
): Promise<void> {
  const keys = getUploadKeys();
  if (!keys) return;
  const update = (status: 'processing' | 'success' | 'error', message: string): void =>
    updateStep(accountId, FISTFUL_STEP.key, status, message);
  update('processing', 'Sending transactions...');
  try {
    const described = await reader.describeAccount(api as never, accountId, displayName, known);
    const followed = monarchId !== undefined && isFollowed(monarchId) ? monarchId : undefined;
    const account = followed ? { ...described, continues: { institution: MONARCH, number: followed } } : described;
    const { added, changed } = await sendAccount(keys, account, (from) =>
      reader.read(api as never, accountId, from ?? getFirstMonth(monarchId)),
    );
    // Categories, tags and notes are the user's, and only Monarch has them
    if (followed) await sendMonarchSide(keys, followed);
    const parts = [...(added > 0 ? [`${added} new`] : []), ...(changed > 0 ? [`${changed} updated`] : [])];
    update('success', parts.join(', ') || 'Up to date');
  } catch (error) {
    debugLog('Could not send an account to Fistful:', error);
    update('error', describeProblem(error as Error));
  }
}
