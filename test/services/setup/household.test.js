import { getFilteredAccounts } from '../../../src/api/monarchAccounts';
import { isFromThisHousehold } from '../../../src/services/setup/household';

vi.mock('../../../src/api/monarchAccounts', () => ({ getFilteredAccounts: vi.fn() }));

describe('isFromThisHousehold', () => {
  const account = (id) => ({ monarchAccount: id && { id } });

  beforeEach(() => {
    getFilteredAccounts.mockReset().mockResolvedValue([{ id: 'm1' }, { id: 'm2' }]);
  });

  it.each([
    ['Monarch knows one of the accounts', [account('gone'), account('m2')], true],
    ['Monarch knows none of them', [account('x'), account('y')], false],
  ])('when %s', async (_when, accounts, expected) => {
    expect(await isFromThisHousehold(accounts)).toBe(expected);
  });

  it('asks Monarch nothing when no account goes there', async () => {
    expect(await isFromThisHousehold([account(null), {}])).toBe(true);
    expect(getFilteredAccounts).not.toHaveBeenCalled();
  });

  it('does not guess when Monarch gives no answer', async () => {
    getFilteredAccounts.mockRejectedValue(new Error('signed out'));
    await expect(isFromThisHousehold([account('m1')])).rejects.toThrow('signed out');
  });
});
