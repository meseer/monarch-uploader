/**
 * Canada Life transaction IDs must never change.
 *
 * They are stored in every user's upload history and in the notes of pending
 * transactions in Monarch. The IDs below were calculated with the code from
 * before the move to a module.
 */

import { separateAndDeduplicateTransactions } from '../../../src/services/common/pendingReconciliation';
import manifest from '../../../src/integrations/canadalife/manifest';
import syncHooks from '../../../src/integrations/canadalife/sinks/monarch/syncHooks';
import { PENDING_ACTIVITY, buildActivities } from './fixtures';

const identify = (settled, pending = []) =>
  separateAndDeduplicateTransactions({
    settled,
    pending,
    txIdPrefix: manifest.txIdPrefix,
    getPendingIdFields: syncHooks.getPendingIdFields,
    getSettledRefId: syncHooks.getSettledRefId,
    getPendingRefId: syncHooks.getPendingRefId,
    getSettledAmount: syncHooks.getSettledAmount,
  });

describe('Canada Life transaction IDs', () => {
  it('match the ones of the legacy integration', async () => {
    const { settled, pending } = await identify(
      [...buildActivities(), { Date: '2026-09-04T00:00:00' }],
      [PENDING_ACTIVITY],
    );
    expect(settled.map(syncHooks.getSettledRefId)).toEqual([
      'cl-tx:d2b492dfa6497de2',
      'cl-tx:f02b2ced39ea1cff',
      'cl-tx:e042c86c8012512e',
    ]);
    expect(pending.map((tx) => tx.generatedId)).toEqual(['cl-tx:d9c30398e57620be']);
  });

  it('reach the processed transactions, so the upload is remembered under them', async () => {
    const { settled, pending } = await identify(buildActivities(), [PENDING_ACTIVITY]);
    const processed = syncHooks.processTransactions(settled, pending, { includePending: true });
    expect(processed.settled.map(syncHooks.getSettledRefId)).toEqual([
      'cl-tx:d2b492dfa6497de2',
      'cl-tx:f02b2ced39ea1cff',
    ]);
    expect(processed.pending.map(syncHooks.getPendingRefId)).toEqual(['cl-tx:d9c30398e57620be']);
    expect(processed.pending[0].pendingId).toBe('cl-tx:d9c30398e57620be');
  });
});
