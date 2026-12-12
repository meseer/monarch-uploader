/**
 * Tests for the Rogers Bank activity helpers (source layer)
 *
 * The test time zone is America/Vancouver (vite.config.mjs), so a pending
 * activity timestamped in Eastern Time can land on the previous local day.
 */

import {
  isSettledTransaction,
  isPendingTransaction,
  getLocalDateFromActivityId,
  separateActivities,
} from '../../../src/integrations/rogersbank/source/transactions';

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

const pendingId = (iso) => btoa(`DT|${iso}`);

describe('activity status', () => {
  test('APPROVED is settled and PENDING is pending', () => {
    expect(isSettledTransaction({ activityStatus: 'APPROVED' })).toBe(true);
    expect(isPendingTransaction({ activityStatus: 'APPROVED' })).toBe(false);
    expect(isPendingTransaction({ activityStatus: 'PENDING' })).toBe(true);
    expect(isSettledTransaction({ activityStatus: 'PENDING' })).toBe(false);
  });
});

describe('getLocalDateFromActivityId', () => {
  test('converts an Eastern timestamp after midnight to the previous local (Pacific) day', () => {
    expect(getLocalDateFromActivityId(pendingId('2026-02-20T01:30:00-05:00'))).toBe('2026-02-19');
  });

  test('keeps the same day when the local time is still that day', () => {
    expect(getLocalDateFromActivityId(pendingId('2026-07-15T15:49:53-04:00'))).toBe('2026-07-15');
  });

  test.each([
    ['missing', undefined],
    ['empty', ''],
    ['not base64', '%%%'],
    ['not a date', btoa('DT|not-a-date')],
  ])('returns null when the activity ID is %s', (_label, activityId) => {
    expect(getLocalDateFromActivityId(activityId)).toBeNull();
  });
});

describe('separateActivities', () => {
  test('splits activities by status, oldest first, and drops other statuses', () => {
    const newest = { referenceNumber: 'R3', activityStatus: 'APPROVED', date: '2026-01-03' };
    const declined = { referenceNumber: 'R2', activityStatus: 'DECLINED', date: '2026-01-02' };
    const oldest = { referenceNumber: 'R1', activityStatus: 'APPROVED', date: '2026-01-01' };

    const { settled, pending } = separateActivities([newest, declined, oldest]);

    expect(settled).toEqual([oldest, newest]);
    expect(pending).toEqual([]);
  });

  test('moves a pending activity to its local date, without changing the input', () => {
    const tx = { activityStatus: 'PENDING', date: '2026-02-20', activityId: pendingId('2026-02-20T01:30:00-05:00') };

    const { pending } = separateActivities([tx]);

    expect(pending).toEqual([{ ...tx, date: '2026-02-19' }]);
    expect(tx.date).toBe('2026-02-20');
  });

  test('keeps the reported date of a pending activity whose ID has no timestamp', () => {
    const tx = { activityStatus: 'PENDING', date: '2026-02-20', activityId: 'opaque' };

    expect(separateActivities([tx]).pending).toEqual([tx]);
  });

  test('keeps a pending activity whose ID gives the same date', () => {
    const tx = { activityStatus: 'PENDING', date: '2026-07-15', activityId: pendingId('2026-07-15T15:49:53-04:00') };

    expect(separateActivities([tx]).pending).toEqual([tx]);
  });
});
