import { findAccountsToClose, markAccountClosed, reopenListedAccounts } from '../../../src/services/common/accountClosure';
import accountService from '../../../src/services/common/accountService';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn(), getTodayLocal: () => '2026-03-10' }));
vi.mock('../../../src/services/common/accountService', () => ({ default: { getAccounts: vi.fn(), updateAccountInList: vi.fn(() => true) } }));

const entry = (id, overrides = {}) => ({ srcAccount: { id, nickname: `Name ${id}` }, monarchAccount: { id: `m-${id}` }, syncEnabled: true, ...overrides });
const params = (...ids) => ({ integrationId: 'test', accountKeyName: 'srcAccount', listed: ids.map((accountId) => ({ accountId })) });

describe('accountClosure', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('finds mapped, enabled accounts that are no longer listed', () => {
    accountService.getAccounts.mockReturnValue([
      entry('listed'), entry('gone'), entry('gone-unmapped', { monarchAccount: null }), entry('gone-off', { syncEnabled: false }),
      entry('gone-closed', { status: 'closed' }), { monarchAccount: { id: 'm' } },
    ]);
    expect(findAccountsToClose(params('listed'))).toEqual([
      { id: 'gone', nickname: 'Name gone', accountId: 'gone', displayName: 'Name gone', pendingClose: true },
    ]);
  });

  it('names an account by its ID when nothing else is stored', () => {
    accountService.getAccounts.mockReturnValue([entry('x', { srcAccount: { id: 'x' } })]);
    expect(findAccountsToClose(params('listed'))[0].displayName).toBe('x');
  });

  it('reopens closed accounts that are listed again', () => {
    accountService.getAccounts.mockReturnValue([entry('back', { status: 'closed' }), entry('gone', { status: 'closed' }), entry('open')]);
    reopenListedAccounts(params('back', 'open'));
    expect(accountService.updateAccountInList.mock.calls).toEqual([['test', 'back', { status: 'active', closedDate: null }]]);
  });

  it('marks an account closed today', () => {
    markAccountClosed('test', 'gone');
    accountService.updateAccountInList.mockReturnValueOnce(false);
    markAccountClosed('test', 'gone');
    expect(accountService.updateAccountInList).toHaveBeenCalledWith('test', 'gone', { status: 'closed', closedDate: '2026-03-10' });
  });
});
