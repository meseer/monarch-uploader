/**
 * Fistful Sink
 *
 * Takes an account in addition to Monarch. Fistful says how far back it needs it.
 */

import { FistfulRefusedError } from '../../api/fistfulSetup';
import { openSync } from '../../services/fistfulUploads/sendAccount';
import { getFirstMonth, getUploadKeys, isFollowed, MONARCH } from '../../services/fistfulUploads/uploadKeys';
import type { AccountSink } from '../types';

const PROBLEMS: Record<string, string> = {
  key_changed: 'Your encryption key has changed. Turn transaction sync off and on in the settings.',
  not_allowed: 'Transaction sync is not available for your account.',
  signed_out: 'Sign in to Fistful in the settings.',
  version_retired: 'Update Monarch Uploader to use Fistful.',
};

export const fistfulSink: AccountSink = {
  step: { key: 'fistful', name: 'Fistful upload' },

  async open(account, monarchId) {
    const keys = getUploadKeys();
    if (!keys) return null;
    // Monarch's own account does not go on from itself
    const isContinued = monarchId !== undefined && monarchId !== account.number && isFollowed(monarchId);
    const { fetchFrom, send } = await openSync(
      keys,
      isContinued ? { ...account, continues: { institution: MONARCH, number: monarchId } } : account,
    );
    return {
      from: `${fetchFrom ?? getFirstMonth(monarchId)}-01`,
      async send(facts) {
        const { added, changed } = await send(facts);
        const parts = [...(added > 0 ? [`${added} new`] : []), ...(changed > 0 ? [`${changed} updated`] : [])];
        return parts.join(', ') || 'Up to date';
      },
    };
  },

  describeProblem: (error) =>
    (error instanceof FistfulRefusedError && PROBLEMS[error.type]) || `${error.message}\nWill retry on the next sync`,
};
