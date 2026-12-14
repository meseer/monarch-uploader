/**
 * Tests for collectMonarchPendingIds
 */

import { collectMonarchPendingIds } from '../../../src/services/common/pendingReconciliation';

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
  formatDate: vi.fn(),
}));

vi.mock('../../../src/api/monarch', () => ({ default: {} }));

describe('collectMonarchPendingIds', () => {
  it('collects the pending IDs from the notes of Monarch pending rows', () => {
    const ids = collectMonarchPendingIds('rb-tx', [
      { id: 'm-1', notes: 'rb-tx:0123456789abcdef' },
      { id: 'm-2', notes: 'Lunch with the team\nrb-tx:fedcba9876543210' },
    ]);

    expect([...ids]).toEqual(['rb-tx:0123456789abcdef', 'rb-tx:fedcba9876543210']);
  });

  it('ignores rows without an ID of this integration', () => {
    const ids = collectMonarchPendingIds('rb-tx', [
      { id: 'm-1', notes: 'mbna-tx:0123456789abcdef' },
      { id: 'm-2', notes: '' },
      { id: 'm-3', notes: null },
      { id: 'm-4' },
    ]);

    expect(ids.size).toBe(0);
  });

  it('returns an empty set when there are no rows', () => {
    expect(collectMonarchPendingIds('rb-tx', null).size).toBe(0);
    expect(collectMonarchPendingIds('rb-tx', undefined).size).toBe(0);
    expect(collectMonarchPendingIds('rb-tx', []).size).toBe(0);
  });
});
