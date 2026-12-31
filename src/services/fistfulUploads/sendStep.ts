/**
 * Send Step
 *
 * The step of a sync that sends an account's transactions to Fistful, for
 * institutions that still read the account a second time for it. The others go
 * through `common/accountHolder` (ADR-021).
 */

import { debugLog } from '../../core/utils';
import type { AccountSource } from '../../integrations/accountSource';
import { fistfulSink } from '../../sinks/fistful/accountSink';
import type { BankFactsReader } from './bankFacts';
import { getUploadKeys } from './uploadKeys';

type UpdateStep = (
  accountId: string,
  step: string,
  status: 'processing' | 'success' | 'error' | 'skipped',
  message: string,
) => void;

/** Whether the user turned it on, and this institution can do it */
export const isSentToFistful = (reader: BankFactsReader | AccountSource | null | undefined): boolean =>
  Boolean(reader) && getUploadKeys() !== null;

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
  if (!getUploadKeys()) return;
  const update = (status: 'processing' | 'success' | 'error' | 'skipped', message: string): void =>
    updateStep(accountId, fistfulSink.step.key, status, message);
  update('processing', 'Sending transactions...');
  try {
    const account = await reader.describeAccount(api as never, accountId, displayName, known);
    const sync = await fistfulSink.open(account, monarchId);
    if (!sync) {
      update('skipped', 'Turned off');
      return;
    }
    const facts = await reader.read(api as never, accountId, sync.from.slice(0, 7));
    update('success', await sync.send(facts));
  } catch (error) {
    debugLog('Could not send an account to Fistful:', error);
    update('error', fistfulSink.describeProblem(error as Error));
  }
}
