import {
  areAllAccountsClosed,
  closeAccount,
  closeAccountWithProgress,
  planClosures,
  reportClosures,
} from '../../../src/services/common/accountClosure';
import accountService from '../../../src/services/common/accountService';
import monarchApi from '../../../src/api/monarch';
import toast from '../../../src/ui/toast';
import { showClosedAccountsDialog } from '../../../src/ui/components/closedAccountsDialog';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn(), getTodayLocal: () => '2026-03-10' }));
vi.mock('../../../src/api/monarch', () => ({ default: { uploadBalance: vi.fn(), closeAccount: vi.fn() } }));
vi.mock('../../../src/ui/toast', () => ({ default: { show: vi.fn() } }));
vi.mock('../../../src/ui/components/closedAccountsDialog', () => ({ showClosedAccountsDialog: vi.fn() }));
vi.mock('../../../src/services/common/accountService', () => ({
  default: {
    getAccounts: vi.fn(),
    getAccountData: vi.fn(),
    getMonarchAccountMapping: vi.fn(),
    updateAccountInList: vi.fn(() => true),
  },
}));

const entry = (id, overrides = {}) => ({
  srcAccount: { id, nickname: `Plan ${id}` },
  monarchAccount: { id: `m-${id}`, displayName: `Monarch ${id}` },
  syncEnabled: true,
  lastSyncDate: '2026-02-01',
  ...overrides,
});
const store = (...entries) => {
  const byId = (id) => entries.find((item) => item.srcAccount?.id === id) ?? null;
  accountService.getAccounts.mockReturnValue(entries);
  accountService.getAccountData.mockImplementation((_id, accountId) => byId(accountId));
  accountService.getMonarchAccountMapping.mockImplementation(
    (_id, accountId) => byId(accountId)?.monarchAccount ?? null,
  );
};
const ASK = { finalSync: false, confirm: true, closeInMonarch: 'offer' };
const plan = (listed, policy = ASK, describe = undefined) =>
  planClosures({
    integrationId: 'test',
    displayName: 'Test Bank',
    accountKeyName: 'srcAccount',
    policy,
    describe,
    listed: listed.map((accountId) => ({ accountId })),
  });
const answer = (overrides = {}) =>
  showClosedAccountsDialog.mockResolvedValue({
    confirmed: true,
    selectedAccountIds: ['a'],
    closeInMonarch: true,
    closedDate: '2026-03-08',
    ...overrides,
  });
const ids = (accounts) => accounts.map((account) => account.accountId);

beforeEach(() => {
  vi.clearAllMocks();
  store(entry('a'), entry('b'));
  answer();
  monarchApi.uploadBalance.mockResolvedValue(true);
  monarchApi.closeAccount.mockResolvedValue({ deactivatedAt: '2026-03-08' });
});

describe('planClosures', () => {
  it('asks nothing when every account is listed', async () => {
    expect(await plan(['a', 'b'])).toEqual({ closing: [], keptOpen: [] });
    expect(showClosedAccountsDialog).not.toHaveBeenCalled();
  });

  it('asks only about mapped, enabled and open accounts', async () => {
    store(
      entry('a'),
      entry('off', { syncEnabled: false }),
      entry('closed', { status: 'closed' }),
      entry('unmapped', { monarchAccount: null }),
      { monarchAccount: { id: 'm' } },
    );
    await plan(['listed']);
    expect(showClosedAccountsDialog).toHaveBeenCalledWith({
      title: 'Closed Test Bank Accounts?',
      description: 'Test Bank no longer lists these accounts. Select the ones that are closed.',
      defaultClosedDate: '2026-03-10',
      offerCloseInMonarch: true,
      accounts: [{ id: 'a', name: 'Plan a', monarchAccountName: 'Monarch a', lastSyncDate: '2026-02-01' }],
    });
  });

  it('uses the wording of the integration and the options of the policy', async () => {
    await plan([], { ...ASK, closeInMonarch: 'never' }, async () => ({
      title: 'T',
      description: 'D',
      defaultClosedDate: '2026-03-01',
    }));
    expect(showClosedAccountsDialog).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'T', defaultClosedDate: '2026-03-01', offerCloseInMonarch: false }),
    );
    await plan([], { ...ASK, finalSync: true });
    expect(showClosedAccountsDialog.mock.calls[1][0].description).toContain('synced one last time first');
  });

  it('closes the selected accounts and leaves the others for next time', async () => {
    const { closing, keptOpen } = await plan([], { ...ASK, finalSync: true });
    expect(closing).toEqual([
      {
        id: 'a',
        nickname: 'Plan a',
        accountId: 'a',
        displayName: 'Plan a',
        closure: { closeInMonarch: true, closedDate: '2026-03-08', finalSync: true },
      },
    ]);
    expect(ids(keptOpen)).toEqual(['b']);
  });

  it('closes nothing when the user skips', async () => {
    answer({ confirmed: false });
    const { closing, keptOpen } = await plan([]);
    expect([closing, ids(keptOpen)]).toEqual([[], ['a', 'b']]);
  });

  it('closes without asking where not listed always means closed, but never in Monarch', async () => {
    store(entry('a', { srcAccount: { id: 'a' } }), entry('b'));
    const { closing } = await plan(['b'], { finalSync: true, confirm: false, closeInMonarch: 'never' });
    expect(closing).toEqual([
      expect.objectContaining({
        displayName: 'a',
        closure: { closeInMonarch: false, closedDate: '2026-03-10', finalSync: true },
      }),
    ]);
    expect(showClosedAccountsDialog).not.toHaveBeenCalled();
  });

  it('asks anyway when nothing is listed at all', async () => {
    await plan([], { finalSync: true, confirm: false, closeInMonarch: 'never' });
    expect(showClosedAccountsDialog).toHaveBeenCalledTimes(1);
  });

  it('resumes accounts that are listed again', async () => {
    store(
      entry('a', { status: 'closed', syncEnabled: false }),
      entry('b', { status: 'closed', monarchAccount: { id: 'm-b', deactivatedAt: '2026-01-01' } }),
      entry('c'),
    );
    await plan(['a', 'b', 'c']);
    const fields = { status: 'active', closedDate: null, syncEnabled: true };
    expect(accountService.updateAccountInList.mock.calls).toEqual([
      ['test', 'a', fields],
      ['test', 'b', fields],
    ]);
    expect(toast.show.mock.calls).toEqual([['Open again: Plan b. Reopen in Monarch too.', 'warning']]);
  });
});

describe('areAllAccountsClosed', () => {
  it.each([
    [[], false],
    [[entry('a', { status: 'closed' })], true],
    [[entry('a', { status: 'closed' }), entry('b')], false],
  ])('case %#', (entries, expected) => {
    store(...entries);
    expect(areAllAccountsClosed('test')).toBe(expected);
  });
});

describe('closeAccount', () => {
  const closing = (closure = {}) => ({
    accountId: 'a',
    displayName: 'My "A"',
    closure: { closeInMonarch: true, closedDate: '2026-03-08', finalSync: false, ...closure },
  });

  it('sets the balance to zero, then closes the account in Monarch and here', async () => {
    expect(await closeAccount('test', closing())).toEqual({ status: 'closed' });
    expect(monarchApi.uploadBalance.mock.calls).toEqual([
      ['m-a', '"Date","Total Equity","Account Name"\n"2026-03-08","0","My ""A"""\n', '2026-03-08', '2026-03-08'],
    ]);
    expect(monarchApi.closeAccount.mock.calls).toEqual([['m-a', '2026-03-08']]);
    expect(accountService.updateAccountInList.mock.calls).toEqual([
      [
        'test',
        'a',
        {
          status: 'closed',
          closedDate: '2026-03-08',
          syncEnabled: false,
          lastSyncBalance: 0,
          lastSyncBalanceDate: '2026-03-08',
          monarchAccount: { id: 'm-a', displayName: 'Monarch a', currentBalance: 0, deactivatedAt: '2026-03-08' },
        },
      ],
    ]);
  });

  it('also clears balances the final sync uploaded after the closing day', async () => {
    await closeAccount('test', closing({ finalSync: true }));
    const [, csv, from, to] = monarchApi.uploadBalance.mock.calls[0];
    expect(csv.match(/\d{4}-\d{2}-\d{2}","0"/g).map((row) => row.slice(0, 10))).toEqual([
      '2026-03-08',
      '2026-03-09',
      '2026-03-10',
    ]);
    expect([from, to]).toEqual(['2026-03-08', '2026-03-10']);
  });

  it('closes the account even if the zero balance could not be uploaded', async () => {
    monarchApi.uploadBalance.mockRejectedValue(new Error('no'));
    expect(await closeAccount('test', closing())).toEqual({ status: 'closed' });
  });

  it('closes only here when Monarch should stay as it is', async () => {
    expect(await closeAccount('test', closing({ closeInMonarch: false }))).toEqual({ status: 'closedLocally' });
    expect(monarchApi.uploadBalance).not.toHaveBeenCalled();
    expect(monarchApi.closeAccount).not.toHaveBeenCalled();
    expect(accountService.updateAccountInList).toHaveBeenCalledWith('test', 'a', {
      status: 'closed',
      closedDate: '2026-03-08',
      syncEnabled: false,
    });
  });

  it('closes here when Monarch no longer has the account', async () => {
    monarchApi.closeAccount.mockRejectedValue(new Error('Account not found'));
    expect(await closeAccount('test', closing())).toEqual({ status: 'notInMonarch' });
    expect(accountService.updateAccountInList).toHaveBeenCalledTimes(1);
  });

  it('keeps the account open when Monarch refuses, to ask again next time', async () => {
    monarchApi.closeAccount.mockRejectedValue(new Error('server error'));
    expect(await closeAccount('test', closing())).toEqual({ status: 'failed', error: 'server error' });
    expect(accountService.updateAccountInList).not.toHaveBeenCalled();
  });

  it.each([
    [{}, () => {}, 'Closing in Monarch...', ['success', 'Closed (2026-03-08)']],
    [{ closeInMonarch: false }, () => {}, 'Marking closed...', ['success', 'Closed in uploader (2026-03-08)']],
    [
      {},
      () => monarchApi.closeAccount.mockRejectedValue(new Error('does not exist')),
      'Closing in Monarch...',
      ['success', 'Closed in uploader (not in Monarch)'],
    ],
    [
      {},
      () => monarchApi.closeAccount.mockRejectedValue(new Error('boom')),
      'Closing in Monarch...',
      ['error', 'boom'],
    ],
  ])('shows its progress, case %#', async (closure, arrange, started, finished) => {
    arrange();
    const update = vi.fn();
    await closeAccountWithProgress('test', closing(closure), update);
    expect(update.mock.calls).toEqual([
      ['a', 'closeAccount', 'processing', started],
      ['a', 'closeAccount', ...finished],
    ]);
  });
});

describe('reportClosures', () => {
  const failed = { status: 'failed', error: 'server error' };
  it.each([
    [[{ status: 'closed' }], 'Closed 1 account(s) in Monarch ($0 balance) and uploader', 'info'],
    [[{ status: 'closedLocally' }], 'Marked 1 account(s) as closed in uploader', 'info'],
    [[{ status: 'notInMonarch' }], 'Closed 1 account(s) in uploader; 1 already missing from Monarch', 'warning'],
    [
      [{ status: 'closed' }, failed],
      'Closed 1 account(s) in uploader; 1 failed in Monarch (kept open to retry)',
      'warning',
    ],
    [[failed], 'Failed to close selected account(s) in Monarch: server error', 'error'],
  ])('case %#', (outcomes, message, type) => {
    reportClosures(outcomes);
    expect(toast.show.mock.calls).toEqual([[message, type]]);
  });

  it('says nothing when nothing was to be closed', () => {
    reportClosures([]);
    expect(toast.show).not.toHaveBeenCalled();
  });
});
