/**
 * Closing a Questrade account, end to end: only the network, Monarch and the
 * dialogs are faked. The expected results match what the integration did before
 * it became a module, except where a comment says otherwise.
 */

import monarchApi from '../../../src/api/monarch';
import { createGMHttpClient } from '../../../src/core/httpClient';
import { registerIntegration, unregisterIntegration } from '../../../src/core/integrationRegistry';
import * as questrade from '../../../src/integrations/questrade';
import { planClosures } from '../../../src/services/common/accountClosure';
import { syncAccountsTogether } from '../../../src/services/common/multiAccountSync';
import { showClosedAccountsDialog } from '../../../src/ui/components/closedAccountsDialog';
import { START, respond, stored } from './closureScenarios';
import { ALL_SCOPES, addSession } from './helpers';

vi.mock('../../../src/api/monarch', () => ({
  default: {
    uploadBalance: vi.fn(async () => true),
    uploadTransactions: vi.fn(async () => true),
    getHoldings: vi.fn(async () => null),
    closeAccount: vi.fn(),
  },
}));
vi.mock('../../../src/ui/toast', () => ({ default: { show: vi.fn() } }));
vi.mock('../../../src/ui/components/fistfulOffer', () => ({
  offerFistfulBeforeFirstSync: vi.fn(),
  showFistfulDuringSync: vi.fn(async () => {}),
}));
vi.mock('../../../src/ui/components/closedAccountsDialog', () => ({ showClosedAccountsDialog: vi.fn() }));
vi.mock('../../../src/ui/components/progressDialog', () => ({
  showProgressDialog: () => ({
    initSteps: vi.fn(),
    updateStepStatus: vi.fn(),
    updateProgress: vi.fn(),
    updateBalanceChange: vi.fn(),
    onCancel: vi.fn(),
    isCancelled: () => false,
    hideCancel: vi.fn(),
    showSummary: vi.fn(),
  }),
}));

const { manifest, source, syncHooks } = questrade;
const storage = new Map();
const accounts = () => JSON.parse(storage.get('questrade_accounts_list'));
const gone = () => accounts().find((entry) => entry.questradeAccount.id === 'gone');

async function sync(scenario) {
  GM_xmlhttpRequest.mockImplementation(({ url, onload }) => onload({ responseHeaders: '', ...respond(scenario, url) }));
  const api = questrade.createApi(createGMHttpClient());
  const listed = await api.getAccountsSummary();
  const closures = await planClosures({
    integrationId: 'questrade',
    displayName: 'Questrade',
    accountKeyName: manifest.accountKeyName,
    policy: manifest.accountClosure,
    listed,
  });
  return syncAccountsTogether({
    integrationId: 'questrade',
    manifest,
    hooks: syncHooks,
    source,
    api,
    closures,
    accounts: listed.map((account) => ({ account, accountDisplayName: account.displayName })),
  });
}

beforeAll(() => registerIntegration({ ...questrade, api: {}, auth: null }));
afterAll(() => {
  unregisterIntegration('questrade');
});
beforeEach(() => {
  vi.clearAllMocks();
  storage.clear();
  storage.set('questrade_accounts_list', JSON.stringify(stored()));
  GM_deleteValue.mockImplementation((key) => {
    storage.delete(key);
  });
  GM_getValue.mockImplementation((key, fallback) => storage.get(key) ?? fallback);
  GM_setValue.mockImplementation((key, value) => {
    storage.set(key, value);
  });
  addSession('all', { scope: ALL_SCOPES });
  monarchApi.closeAccount.mockResolvedValue({ deactivatedAt: START });
  showClosedAccountsDialog.mockResolvedValue({
    confirmed: true,
    selectedAccountIds: ['gone'],
    closeInMonarch: false,
    closedDate: START,
  });
});

it.each([
  // scenario, closed, balance uploaded, uploaded transactions
  ['still answers with data', true, true, ['o-1', 'w-1']],
  ['answers, nothing left', true, false, []],
  ['history but no current balance', true, true, ['o-1', 'w-1']],
  ['positions request fails', true, true, ['o-1', 'w-1']],
  ['nothing listed at all', true, true, ['o-1', 'w-1']],
  // Used to upload nothing; transactions no longer wait for the balance
  ['balance request fails', false, false, ['o-1', 'w-1']],
  // Used to upload the half that loaded, which repeated the trade on the next sync
  ['orders request fails', false, true, []],
  ['activity request fails', false, true, []],
  ['activity without an order list', false, true, []],
  // Used to stay open for good; the user now confirms the closure first
  ['account is unknown (404)', true, false, []],
])('%s', async (scenario, closed, hasBalance, transactionIds) => {
  await sync(scenario);
  expect(gone().status === 'closed').toBe(closed);
  expect(gone().lastSyncDate !== START).toBe(closed);
  expect(monarchApi.uploadBalance.mock.calls.some(([id]) => id === 'm-gone')).toBe(hasBalance);
  expect(
    gone()
      .uploadedTransactions.map((tx) => tx.id)
      .sort(),
  ).toEqual(transactionIds);
  expect(monarchApi.closeAccount).not.toHaveBeenCalled();
});

it('closes nothing when the account list cannot be loaded', async () => {
  await expect(sync('account list fails')).rejects.toThrow('status 500');
  expect(accounts()).toEqual(stored());
});

it('leaves the account alone when the user says it is not closed', async () => {
  showClosedAccountsDialog.mockResolvedValue({
    confirmed: false,
    selectedAccountIds: [],
    closeInMonarch: false,
    closedDate: '',
  });
  await sync('still answers with data');
  expect(gone()).toEqual(stored()[1]);
});

it('closes it in Monarch after the last data is in, and asks no more', async () => {
  showClosedAccountsDialog.mockResolvedValue({
    confirmed: true,
    selectedAccountIds: ['gone'],
    closeInMonarch: true,
    closedDate: START,
  });
  expect(await sync('still answers with data')).toMatchObject({ success: 1, failed: 0, closed: 1 });
  const [finalSync, zero] = monarchApi.uploadBalance.mock.calls.filter(([id]) => id === 'm-gone');
  expect(finalSync[1]).toContain('"100"');
  expect(zero[1]).not.toContain('"100"');
  expect(zero[1].trim().split('\n')).toHaveLength(12);
  expect(monarchApi.closeAccount.mock.calls).toEqual([['m-gone', START]]);

  await sync('still answers with data');
  expect(showClosedAccountsDialog).toHaveBeenCalledTimes(1);
});

it('tries again after a failed final sync, without repeating transactions', async () => {
  await sync('balance request fails');
  expect(await sync('still answers with data')).toMatchObject({ closed: 1 });
  expect(monarchApi.uploadTransactions).toHaveBeenCalledTimes(1);
  expect(gone().uploadedTransactions).toHaveLength(2);
});
