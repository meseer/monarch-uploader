import { handleMissingAccounts } from '../../../src/services/common/missingAccounts';
import accountService from '../../../src/services/common/accountService';
import monarchApi from '../../../src/api/monarch';
import toast from '../../../src/ui/toast';
import { showBusyOverlay } from '../../../src/ui/components/busyOverlay';
import { showClosedAccountsDialog } from '../../../src/ui/components/closedAccountsDialog';

vi.mock('../../../src/api/monarch', () => ({ default: { uploadBalance: vi.fn(), closeAccount: vi.fn() } }));
vi.mock('../../../src/ui/toast', () => ({ default: { show: vi.fn() } }));
vi.mock('../../../src/ui/components/busyOverlay', () => ({ showBusyOverlay: vi.fn() }));
vi.mock('../../../src/ui/components/closedAccountsDialog', () => ({ showClosedAccountsDialog: vi.fn() }));
vi.mock('../../../src/services/common/accountService', () => ({
  default: {
    getAccounts: vi.fn(), getAccountData: vi.fn(), getMonarchAccountMapping: vi.fn(), updateAccountInList: vi.fn(() => true),
  },
}));

const entry = (id, overrides = {}) => ({
  testAccount: { id, nickname: `Plan ${id}` },
  monarchAccount: { id: `m-${id}`, displayName: `Monarch ${id}` },
  syncEnabled: true,
  lastSyncDate: '2026-08-01',
  ...overrides,
});
const PROMPT = { title: 'T', description: 'D', note: 'N', defaultClosedDate: '2026-09-01', closedDateHint: 'H' };
const describeMissing = vi.fn(async () => PROMPT);
const run = (listed = []) => handleMissingAccounts({
  integrationId: 'test', accountKeyName: 'testAccount', listed: listed.map((accountId) => ({ accountId })), describe: describeMissing,
});
const store = (...entries) => {
  const byId = (id) => entries.find((item) => item.testAccount.id === id) ?? null;
  accountService.getAccounts.mockReturnValue(entries);
  accountService.getAccountData.mockImplementation((_id, accountId) => byId(accountId));
  accountService.getMonarchAccountMapping.mockImplementation((_id, accountId) => byId(accountId)?.monarchAccount ?? null);
};
const answer = (overrides = {}) => showClosedAccountsDialog.mockResolvedValue({
  confirmed: true, selectedAccountIds: ['a'], closeInMonarch: true, closedDate: '2026-09-02', ...overrides,
});

describe('handleMissingAccounts', () => {
  let busy;
  beforeEach(() => {
    vi.clearAllMocks();
    busy = { close: vi.fn() };
    showBusyOverlay.mockReturnValue(busy);
    monarchApi.uploadBalance.mockResolvedValue(true);
    monarchApi.closeAccount.mockResolvedValue({ deactivatedAt: '2026-09-02' });
    store(entry('a'), entry('b'));
    answer();
  });

  it('asks nothing when every account is listed', async () => {
    expect(await run(['a', 'b'])).toBe(false);
    expect(describeMissing).not.toHaveBeenCalled();
    expect(showClosedAccountsDialog).not.toHaveBeenCalled();
  });

  it('asks only about mapped, enabled and open accounts', async () => {
    store(
      entry('a'), entry('off', { syncEnabled: false }), entry('closed', { status: 'closed' }), entry('unmapped', { monarchAccount: null }),
    );
    await run();
    expect(showClosedAccountsDialog).toHaveBeenCalledWith({
      ...PROMPT,
      defaultCloseInMonarch: true,
      accounts: [{ id: 'a', name: 'Plan a', monarchAccountName: 'Monarch a', lastSyncDate: '2026-08-01' }],
    });
  });

  it('reopens an account that is listed again', async () => {
    store(entry('a', { status: 'closed' }));
    expect(await run(['a'])).toBe(false);
    expect(accountService.updateAccountInList).toHaveBeenCalledWith('test', 'a', { status: 'active', closedDate: null });
  });

  it.each([
    ['skipped', { confirmed: false }],
    ['confirmed with nothing selected', { selectedAccountIds: [] }],
  ])('changes nothing when %s', async (_label, result) => {
    answer(result);
    expect(await run()).toBe(true);
    expect(accountService.updateAccountInList).not.toHaveBeenCalled();
    expect(monarchApi.closeAccount).not.toHaveBeenCalled();
  });

  it('sets the balance to zero, then closes the account in Monarch and here', async () => {
    expect(await run()).toBe(true);
    const [monarchId, csv, from, to] = monarchApi.uploadBalance.mock.calls[0];
    expect([monarchId, from, to]).toEqual(['m-a', '2026-09-02', '2026-09-02']);
    expect(csv).toContain('2026-09-02');
    expect(monarchApi.closeAccount.mock.calls).toEqual([['m-a', '2026-09-02']]);
    expect(accountService.updateAccountInList.mock.calls).toEqual([['test', 'a', {
      status: 'closed',
      closedDate: '2026-09-02',
      syncEnabled: false,
      lastSyncBalance: 0,
      lastSyncBalanceDate: '2026-09-02',
      monarchAccount: {
        id: 'm-a', displayName: 'Monarch a', currentBalance: 0, deactivatedAt: '2026-09-02',
      },
    }]]);
    expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('Closed 1 account(s) in Monarch'), 'info');
    expect(busy.close).toHaveBeenCalled();
  });

  it('closes the account even if the zero balance could not be uploaded', async () => {
    monarchApi.uploadBalance.mockRejectedValue(new Error('no'));
    await run();
    expect(monarchApi.closeAccount).toHaveBeenCalled();
  });

  it('closes only here when Monarch should stay as it is', async () => {
    answer({ closeInMonarch: false });
    await run();
    expect(monarchApi.uploadBalance).not.toHaveBeenCalled();
    expect(accountService.updateAccountInList).toHaveBeenCalledWith('test', 'a', {
      status: 'closed', closedDate: '2026-09-02', syncEnabled: false,
    });
    expect(toast.show).toHaveBeenCalledWith('Marked 1 account(s) as closed in uploader', 'info');
  });

  it('closes here when Monarch no longer has the account', async () => {
    monarchApi.closeAccount.mockRejectedValue(new Error('Account not found'));
    await run();
    expect(accountService.updateAccountInList).toHaveBeenCalledTimes(1);
    expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('1 already missing from Monarch'), 'warning');
  });

  it('keeps an account open when Monarch refuses, to ask again next time', async () => {
    monarchApi.closeAccount.mockRejectedValue(new Error('server error'));
    await run();
    expect(accountService.updateAccountInList).not.toHaveBeenCalled();
    expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('server error'), 'error');
  });

  it('reports a mixed outcome', async () => {
    answer({ selectedAccountIds: ['a', 'b'] });
    monarchApi.closeAccount.mockResolvedValueOnce({ deactivatedAt: 'x' }).mockRejectedValueOnce(new Error('server error'));
    await run();
    expect(toast.show).toHaveBeenCalledWith(
      'Closed 1 account(s) in uploader; 1 failed in Monarch (kept open to retry)', 'warning',
    );
  });
});
