import { withReadCache } from '../../../src/core/readCache';
import wealthsimpleApi from '../../../src/integrations/wealthsimple/source/api';
import { createApi } from '../../../src/integrations/wealthsimple/source/client';
import { findKnownAccount, rememberAccounts } from '../../../src/integrations/wealthsimple/knownAccounts';
import {
  getAccountNameById,
  getAccountNameByType,
} from '../../../src/integrations/wealthsimple/sinks/monarch/transactionRulesHelpers';
import accountService from '../../../src/services/common/accountService';

vi.mock('../../../src/integrations/wealthsimple/source/api', () => ({
  default: { fetchNamedAccounts: vi.fn(), fetchAccountBalance: vi.fn(), fetchCreditCardAccountSummary: vi.fn() },
}));
vi.mock('../../../src/services/common/accountService', () => ({ default: { getAccounts: vi.fn(() => []) } }));

beforeEach(() => {
  vi.clearAllMocks();
  rememberAccounts([]);
  accountService.getAccounts.mockReturnValue([]);
});

it('lists accounts with an ID and a name, and remembers them', async () => {
  wealthsimpleApi.fetchNamedAccounts.mockResolvedValue([
    { id: 'a', nickname: 'Chequing', type: 'CASH' },
    { id: 'b', nickname: '', type: 'TFSA' },
  ]);
  expect(await createApi().getAccounts()).toEqual([
    { id: 'a', nickname: 'Chequing', type: 'CASH', accountId: 'a', displayName: 'Chequing' },
    { id: 'b', nickname: '', type: 'TFSA', accountId: 'b', displayName: 'b' },
  ]);
  expect(findKnownAccount(({ id }) => id === 'a').nickname).toBe('Chequing');
});

it('asks for a balance by the type and currency of the account', async () => {
  rememberAccounts([{ id: 'a', type: 'CREDIT_CARD', currency: 'CAD' }]);
  wealthsimpleApi.fetchAccountBalance.mockResolvedValue({ amount: -5, currency: 'CAD' });
  expect(await createApi().getBalance('a')).toEqual({ currentBalance: -5, currency: 'CAD' });
  expect(wealthsimpleApi.fetchAccountBalance).toHaveBeenCalledWith('a', 'CREDIT_CARD', 'CAD');
});

it('reuses a balance within a sync', async () => {
  rememberAccounts([{ id: 'a', type: 'TFSA', currency: 'CAD' }]);
  wealthsimpleApi.fetchAccountBalance.mockResolvedValue({ amount: 120, currency: 'CAD' });
  const api = createApi();
  await withReadCache(async () => {
    expect(await api.getBalance('a')).toEqual({ currentBalance: 120, currency: 'CAD' });
    expect(await api.getBalance('a')).toEqual({ currentBalance: 120, currency: 'CAD' });
  });
  expect(wealthsimpleApi.fetchAccountBalance).toHaveBeenCalledTimes(1);
});

it('reads the credit limit, or null when there is none', async () => {
  wealthsimpleApi.fetchCreditCardAccountSummary.mockResolvedValueOnce({ creditLimit: 5000 }).mockResolvedValueOnce({});
  expect(await createApi().getCreditLimit('a')).toBe(5000);
  expect(await createApi().getCreditLimit('a')).toBeNull();
});

describe('account names in transfers', () => {
  it('come from the listed accounts, also the ones never synced', () => {
    rememberAccounts([{ id: 'a', type: 'CREDIT_CARD', nickname: 'Card' }]);
    expect(getAccountNameById('a')).toBe('Card');
    expect(getAccountNameByType('CREDIT_CARD')).toBe('Card');
  });

  it('come from the stored accounts until the list is loaded', () => {
    accountService.getAccounts.mockReturnValue([
      {},
      { wealthsimpleAccount: { id: 'a', type: 'CREDIT_CARD', nickname: 'Stored' } },
    ]);
    expect(getAccountNameById('a')).toBe('Stored');
    expect(getAccountNameByType('CREDIT_CARD')).toBe('Stored');
  });

  it('have a fallback', () => {
    expect(getAccountNameById('a')).toBe('Unknown Account');
    expect(getAccountNameById(null)).toBe('Unknown Account');
    expect(getAccountNameByType(undefined)).toBeNull();
  });
});
