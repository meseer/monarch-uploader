import {
  describeProblem,
  isSyncSharingKnown,
  isSyncSharingOn,
  markSyncSharingKnown,
  setSyncSharing,
  shareSyncOutcome,
} from '../../src/services/syncReport';
import { sendSyncOutcome } from '../../src/api/fistful';

vi.mock('../../src/api/fistful', () => ({ sendSyncOutcome: vi.fn() }));

const OUTCOME = { institution: 'neo', result: 'complete', seconds: 4, accounts: 1, transactions: 2 };

describe('sync report', () => {
  let store;
  beforeEach(() => {
    vi.clearAllMocks();
    store = {};
    global.GM_getValue = vi.fn((key, fallback) => (key in store ? store[key] : fallback));
    global.GM_setValue = vi.fn((key, value) => {
      store[key] = value;
    });
    sendSyncOutcome.mockResolvedValue(undefined);
  });

  it('is on until the user turns it off', () => {
    expect(isSyncSharingOn()).toBe(true);
    setSyncSharing(false);
    expect(isSyncSharingOn()).toBe(false);
    setSyncSharing(true);
    expect(isSyncSharingOn()).toBe(true);
  });

  it('sends nothing before the user could read about it, or once it is off', async () => {
    await shareSyncOutcome(OUTCOME);
    expect(sendSyncOutcome).not.toHaveBeenCalled();
    markSyncSharingKnown();
    expect(isSyncSharingKnown()).toBe(true);
    await shareSyncOutcome(OUTCOME);
    expect(sendSyncOutcome).toHaveBeenCalledWith(OUTCOME);
    setSyncSharing(false);
    await shareSyncOutcome(OUTCOME);
    expect(sendSyncOutcome).toHaveBeenCalledTimes(1);
  });

  it('never throws', async () => {
    markSyncSharingKnown();
    sendSyncOutcome.mockRejectedValue(new Error('offline'));
    await expect(shareSyncOutcome(OUTCOME)).resolves.toBeUndefined();
  });

  it.each([
    'Not signed in to TD WebBroker. Sign in, then try again.',
    'MBNA session expired. Please refresh the page and log in again.',
    'Your Questrade session has expired. Please refresh the page.',
    'Auth token expired. Please refresh the page.',
    'Not authenticated with Wealthsimple',
    'Monarch authentication required for uploading transactions',
    'Monarch session not found. Please open Monarch Money in another tab.',
    'Questrade session not found. Please make sure you are logged in to Questrade.',
    'Request failed with status 401',
  ])('knows "%s" as signed out', (message) => {
    expect(describeProblem(new Error(message), 'balance')).toBe('signed_out');
  });

  it('knows a lost connection, and names the step for everything else', () => {
    expect(describeProblem(new Error('HTTP request timed out: GET https://example.com/accounts/1234'), 'balance')).toBe(
      'network',
    );
    expect(describeProblem(new Error('HTTP request failed: GET https://example.com - Network error'), 'balance')).toBe(
      'network',
    );
    expect(describeProblem(new Error('Account 1234 has 401.10 left'), 'load_transactions')).toBe('load_transactions');
    expect(describeProblem('odd', 'other')).toBe('other');
  });
});
