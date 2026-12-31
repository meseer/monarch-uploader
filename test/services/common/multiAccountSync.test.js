import { debugLog } from '../../../src/core/utils';
import { openSetupBeforeSync, saveSetupAfterSync } from '../../../src/ui/components/setupCopy';
import { syncAccountsTogether } from '../../../src/services/common/multiAccountSync';
import { prepareAccountForSync, syncAccount } from '../../../src/services/common/syncOrchestrator';
import { closeAccountWithProgress, reportClosures } from '../../../src/services/common/accountClosure';
import { showProgressDialog } from '../../../src/ui/components/progressDialog';
import { getUploadKeys, isFollowed } from '../../../src/services/fistfulUploads/uploadKeys';
import { openMonarchAccount } from '../../../src/services/migration/monarchSource';
import { fistfulSink } from '../../../src/sinks/fistful/accountSink';
import { sendChangedAccounts } from '../../../src/services/migration/followMonarch';
import { shareSyncOutcome } from '../../../src/services/syncReport';
import { offerFistfulBeforeFirstSync, showFistfulDuringSync } from '../../../src/ui/components/fistfulOffer';

vi.mock('../../../src/core/utils', async (importOriginal) => ({
  ...(await importOriginal()),
  debugLog: vi.fn(),
}));
vi.mock('../../../src/services/common/syncOrchestrator', () => ({
  prepareAccountForSync: vi.fn(),
  syncAccount: vi.fn(),
}));
vi.mock('../../../src/ui/components/progressDialog', () => ({ showProgressDialog: vi.fn() }));
vi.mock('../../../src/ui/components/fistfulOffer', () => ({
  offerFistfulBeforeFirstSync: vi.fn(),
  showFistfulDuringSync: vi.fn(async () => {}),
}));
vi.mock('../../../src/ui/components/setupCopy', () => ({
  offerSetupCopyBeforeSync: vi.fn(),
  openSetupBeforeSync: vi.fn(() => Promise.resolve(true)),
  saveSetupAfterSync: vi.fn(async () => {}),
}));
vi.mock('../../../src/services/fistfulUploads/uploadKeys', () => ({
  getUploadKeys: vi.fn(() => null),
  isFollowed: vi.fn(() => false),
}));
vi.mock('../../../src/sinks/fistful/accountSink', () => ({
  fistfulSink: { step: { key: 'fistful' }, open: vi.fn(async () => null), describeProblem: ({ message }) => message },
}));
vi.mock('../../../src/services/migration/monarchSource', () => ({ openMonarchAccount: vi.fn(async () => null) }));
vi.mock('../../../src/services/migration/followMonarch', () => ({ sendChangedAccounts: vi.fn(async () => false) }));
vi.mock('../../../src/services/syncReport', () => ({
  shareSyncOutcome: vi.fn(async () => {}),
}));
vi.mock('../../../src/services/common/accountClosure', () => ({
  CLOSE_STEP: { key: 'closeAccount', name: 'Close account' },
  closeAccountWithProgress: vi.fn(),
  reportClosures: vi.fn(),
}));

const manifest = { displayName: 'Test Bank' };
const accountsToSync = (...ids) => ids.map((id) => ({ account: { accountId: id }, accountDisplayName: `Name ${id}` }));
const prepared = (id) => ({
  prepared: {
    account: { accountId: id },
    accountDisplayName: `Name ${id}`,
    monarchAccount: { id: `m-${id}` },
    fromDate: '2025-01-01',
    reconstructBalance: false,
    firstSync: true,
  },
});

function mockDialog() {
  const dialog = {
    addCorner: vi.fn(),
    isCancelled: vi.fn(() => false),
    hideCancel: vi.fn(),
    showSummary: vi.fn(),
    initSteps: vi.fn(),
    updateProgress: vi.fn(),
    updateStepStatus: vi.fn(),
  };
  showProgressDialog.mockReturnValue(dialog);
  return dialog;
}

const SOURCE = { open: () => ({}) };
const run = (accounts, closures, source = SOURCE) =>
  syncAccountsTogether({
    integrationId: 'test',
    manifest,
    hooks: {},
    source,
    api: {},
    accounts,
    closures,
  });

describe('syncAccountsTogether', () => {
  let dialog;
  beforeEach(() => {
    vi.clearAllMocks();
    dialog = mockDialog();
    offerFistfulBeforeFirstSync.mockResolvedValue(false);
    showFistfulDuringSync.mockResolvedValue(undefined);
    prepareAccountForSync.mockImplementation(async ({ account }) => prepared(account.accountId));
    syncAccount.mockResolvedValue({ success: true, message: 'ok', uploadedCount: 2 });
  });

  it('does nothing when the setup on Fistful was not opened', async () => {
    openSetupBeforeSync.mockResolvedValueOnce(false);
    expect(await run(accountsToSync('a'))).toMatchObject({ cancelled: true, success: 0, failed: 0 });
    expect([prepareAccountForSync, syncAccount, showProgressDialog].map((mock) => mock.mock.calls.length)).toEqual([
      0, 0, 0,
    ]);
  });

  describe('transactions to Fistful as well', () => {
    const send = vi.fn(async () => 'Up to date');
    const load = vi.fn(async (from) => ({ rows: () => ({}), toFacts: async () => `facts from ${from}` }));
    const source = {
      open: vi.fn(() => ({ describe: async () => ({ name: 'A' }), load })),
    };
    const fistfulSteps = () =>
      dialog.updateStepStatus.mock.calls.filter(([, step]) => step === 'fistful').map(([id, , status]) => [id, status]);
    beforeEach(() => {
      fistfulSink.open.mockResolvedValue({ from: '2026-02-01', send });
      getUploadKeys.mockReturnValue({});
    });
    afterEach(() => getUploadKeys.mockReturnValue(null));

    it('are sent after each account, whatever became of it at Monarch', async () => {
      syncAccount.mockResolvedValueOnce({ success: false, message: 'no', uploadedCount: 0 });
      await run(accountsToSync('a', 'b'), undefined, source);
      expect(fistfulSteps()).toEqual([
        ['a', 'processing'],
        ['a', 'success'],
        ['b', 'processing'],
        ['b', 'success'],
      ]);
      expect(syncAccount.mock.calls.every(([params]) => params.sendsToFistful)).toBe(true);
    });

    it('come from what was loaded for Monarch', async () => {
      syncAccount.mockImplementationOnce(async (params) => {
        await params.load('2026-03-01', { onProgress: () => {} });
        return { success: true, message: 'ok', uploadedCount: 0 };
      });
      await run(accountsToSync('a'), undefined, source);
      expect(source.open.mock.calls[0][1]).toMatchObject({ accountId: 'a' });
      expect(load.mock.calls.map(([from]) => from)).toEqual(['2026-02-01']);
      expect(send).toHaveBeenCalledExactlyOnceWith('facts from 2026-02-01');
    });

    it('come with what the user made of them, for an account that is followed at Monarch', async () => {
      isFollowed.mockReturnValueOnce(true);
      openMonarchAccount.mockResolvedValueOnce({
        describe: async () => ({ name: 'A at Monarch' }),
        load: async () => ({ toFacts: async () => 'categories' }),
      });
      await run(accountsToSync('a'), undefined, source);
      expect(openMonarchAccount).toHaveBeenCalledWith('m-a');
      expect(send.mock.calls.flat()).toEqual(['facts from 2026-02-01', 'categories']);
    });

    it('stay where they are when it is off, or the sync was cancelled', async () => {
      getUploadKeys.mockReturnValue(null);
      await run(accountsToSync('a'), undefined, source);
      getUploadKeys.mockReturnValue({});
      dialog.isCancelled.mockReturnValueOnce(false).mockReturnValue(true);
      await run(accountsToSync('a'), undefined, source);
      expect(send).not.toHaveBeenCalled();
    });
  });

  describe('sharing how it went', () => {
    const FAILED = { success: false, message: 'Name a: refused', uploadedCount: 1, problem: 'balance' };
    const shared = () => shareSyncOutcome.mock.calls.map(([outcome]) => outcome);

    it('tells the bank, the counts and the time, and nothing about the accounts', async () => {
      vi.useFakeTimers({ now: 0, toFake: ['Date'] });
      syncAccount.mockImplementation(async () => {
        vi.setSystemTime(Date.now() + 20000);
        return { success: true, message: 'ok', uploadedCount: 2 };
      });
      await run(accountsToSync('a', 'b'));
      vi.useRealTimers();
      expect(shared()).toEqual([
        { institution: 'test', result: 'complete', seconds: 40, accounts: 2, transactions: 4 },
      ]);
    });

    it('tells where the first failure was', async () => {
      syncAccount
        .mockResolvedValueOnce(FAILED)
        .mockResolvedValueOnce({ ...FAILED, problem: 'network' })
        .mockResolvedValueOnce({ success: true, uploadedCount: 5 });
      await run(accountsToSync('a', 'b', 'c'));
      expect(shared()).toEqual([
        expect.objectContaining({ result: 'partial', problem: 'balance', accounts: 1, transactions: 7 }),
      ]);
      syncAccount.mockResolvedValue(FAILED);
      await run(accountsToSync('a'));
      expect(shared()[1]).toMatchObject({ result: 'failed', problem: 'balance', accounts: 0 });
    });

    it('tells when the user stopped it', async () => {
      dialog.isCancelled.mockReturnValueOnce(false).mockReturnValue(true);
      await run(accountsToSync('a', 'b'));
      expect(shared()).toEqual([expect.objectContaining({ result: 'cancelled', accounts: 1 })]);
    });

    it('is quiet when nothing was synced', async () => {
      prepareAccountForSync.mockResolvedValue({ skipped: true });
      await run(accountsToSync('a'));
      expect(shared()).toEqual([]);
    });
  });

  it('prepares every account before showing the progress dialog or syncing anything', async () => {
    const order = [];
    prepareAccountForSync.mockImplementation(async ({ account }) => {
      order.push(`prepare ${account.accountId}`);
      return prepared(account.accountId);
    });
    showProgressDialog.mockImplementation(() => {
      order.push('dialog');
      return dialog;
    });
    syncAccount.mockImplementation(async ({ account }) => {
      order.push(`sync ${account.accountId}`);
      return { success: true };
    });

    await run(accountsToSync('a', 'b'));
    expect(order).toEqual(['prepare a', 'prepare b', 'dialog', 'sync a', 'sync b']);
  });

  it('waits for the answer to the Fistful offer before it does anything', async () => {
    let answer;
    offerFistfulBeforeFirstSync.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const running = run(accountsToSync('a'));
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(prepareAccountForSync).not.toHaveBeenCalled();
    answer(true);
    await running;
    expect(syncAccount).toHaveBeenCalledTimes(1);
    expect(showFistfulDuringSync).toHaveBeenCalledWith(dialog.addCorner, true);
  });

  it('saves the setup once more when accounts have changed in Monarch', async () => {
    saveSetupAfterSync.mockClear();
    await run(accountsToSync('a'));
    await vi.waitFor(() => expect(sendChangedAccounts).toHaveBeenCalledTimes(1));
    expect(saveSetupAfterSync).toHaveBeenCalledTimes(1);
    sendChangedAccounts.mockResolvedValueOnce(true);
    await run(accountsToSync('a'));
    await vi.waitFor(() => expect(saveSetupAfterSync).toHaveBeenCalledTimes(3));
  });

  it('finishes the sync when the Fistful offer, the setup save or sharing the outcome fails', async () => {
    showFistfulDuringSync.mockRejectedValueOnce(new Error('offer broke'));
    saveSetupAfterSync.mockRejectedValueOnce(new Error('save broke'));
    shareSyncOutcome.mockRejectedValueOnce(new Error('share broke'));

    const result = await run(accountsToSync('a'));
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(result).toMatchObject({ success: 1, failed: 0 });
    const logged = debugLog.mock.calls.map(([message, error]) => [message, error?.message]);
    expect(logged).toEqual(
      expect.arrayContaining([
        ['Could not offer Fistful during the sync:', 'offer broke'],
        ['Could not save the setup after the sync:', 'save broke'],
        ['Could not share how the sync went:', 'share broke'],
      ]),
    );
  });

  it('shows Fistful in the dialog, and does not wait for it', async () => {
    showFistfulDuringSync.mockReturnValue(new Promise(() => {}));
    await run(accountsToSync('a', 'b'));
    expect(showFistfulDuringSync).toHaveBeenCalledTimes(1);
    expect(showFistfulDuringSync).toHaveBeenCalledWith(dialog.addCorner, false);
    expect(syncAccount).toHaveBeenCalledTimes(2);
  });

  it('shows one dialog listing all accounts and shares it between syncs without finalizing each', async () => {
    await run(accountsToSync('a', 'b'));
    expect(showProgressDialog).toHaveBeenCalledTimes(1);
    expect(showProgressDialog.mock.calls[0][0].map((item) => item.key)).toEqual(['a', 'b']);
    expect(showProgressDialog.mock.calls[0][1]).toBe('Syncing Test Bank');
    syncAccount.mock.calls.forEach(([params]) => {
      expect(params.progressDialog).toBe(dialog);
      expect(params.finalize).toBe(false);
    });
  });

  describe('closing accounts', () => {
    const closing = (id, finalSync) => ({
      accountId: id,
      displayName: `Name ${id}`,
      closure: { finalSync, closeInMonarch: true, closedDate: '2026-01-01' },
    });
    const closedIds = () => closeAccountWithProgress.mock.calls.map(([, account]) => account.accountId);
    beforeEach(() => {
      closeAccountWithProgress.mockResolvedValue({ status: 'closed' });
    });

    it('closes an account after its final sync, and only if that worked', async () => {
      syncAccount.mockImplementation(async ({ account }) => ({ success: account.accountId !== 'b' }));
      const result = await run(accountsToSync('open'), {
        closing: [closing('a', true), closing('b', true)],
        keptOpen: [],
      });
      expect(syncAccount.mock.calls.map(([params]) => [params.account.accountId, params.finalSync])).toEqual([
        ['open', false],
        ['a', true],
        ['b', true],
      ]);
      expect(closedIds()).toEqual(['a']);
      expect(dialog.updateStepStatus).toHaveBeenCalledWith(
        'b',
        'closeAccount',
        'skipped',
        'Left open: the final sync failed',
      );
      expect(result).toMatchObject({ success: 1, failed: 1, closed: 1 });
      expect(dialog.showSummary).toHaveBeenCalledWith({ success: 1, failed: 1, skipped: 0, closed: 1 });
    });

    it('closes without a final sync where there is none, in the same dialog', async () => {
      await run(accountsToSync('open'), {
        closing: [closing('a', false)],
        keptOpen: [{ accountId: 'kept', displayName: 'Kept' }],
      });
      expect(prepareAccountForSync).toHaveBeenCalledTimes(1);
      expect(showProgressDialog.mock.calls[0][0].map(({ key, status }) => [key, status])).toEqual([
        ['open', undefined],
        ['a', 'closed'],
        ['kept', undefined],
      ]);
      expect(dialog.updateProgress).toHaveBeenCalledWith('kept', 'skipped', 'Not listed, left as is');
      expect(dialog.initSteps).toHaveBeenCalledWith('a', [{ key: 'closeAccount', name: 'Close account' }]);
      expect(closedIds()).toEqual(['a']);
    });

    it('counts and reports a refusal by Monarch', async () => {
      closeAccountWithProgress.mockResolvedValue({ status: 'failed', error: 'x' });
      expect(await run([], { closing: [closing('a', false)], keptOpen: [] })).toMatchObject({ failed: 1, closed: 0 });
      expect(reportClosures).toHaveBeenCalledWith([{ status: 'failed', error: 'x' }]);
    });

    it('closes nothing after a cancelled mapping or sync', async () => {
      prepareAccountForSync.mockResolvedValueOnce({ cancelled: true, message: 'Cancelled' });
      await run(accountsToSync('open'), { closing: [closing('a', false)], keptOpen: [] });
      syncAccount.mockImplementation(async () => {
        dialog.isCancelled.mockReturnValue(true);
        return { success: true };
      });
      expect(await run([], { closing: [closing('a', true)], keptOpen: [] })).toMatchObject({
        cancelled: true,
        closed: 0,
      });
      expect(closeAccountWithProgress).not.toHaveBeenCalled();
    });
  });

  it('writes a single aggregated summary at the end', async () => {
    const result = await run(accountsToSync('a', 'b'));
    expect(result).toEqual({
      success: 2,
      failed: 0,
      skipped: 0,
      closed: 0,
      cancelled: false,
    });
    expect(dialog.hideCancel).toHaveBeenCalledTimes(1);
    expect(dialog.showSummary).toHaveBeenCalledTimes(1);
    expect(dialog.showSummary).toHaveBeenCalledWith({ success: 2, failed: 0, skipped: 0 });
  });

  it('passes the prepared mapping and dates through', async () => {
    await run(accountsToSync('a'));
    expect(syncAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        monarchAccount: { id: 'm-a' },
        fromDate: '2025-01-01',
        firstSync: true,
        accountDisplayName: 'Name a',
      }),
    );
  });

  it('prepares every account with the chosen start date', async () => {
    await syncAccountsTogether({
      integrationId: 'test',
      manifest,
      hooks: {},
      source: SOURCE,
      api: {},
      accounts: accountsToSync('a', 'b'),
      startDate: '2024-06-01',
    });
    expect(prepareAccountForSync.mock.calls.map(([params]) => params.startDate)).toEqual(['2024-06-01', '2024-06-01']);
  });

  it('shares one lookup of the Monarch accounts between all accounts', async () => {
    await run(accountsToSync('a', 'b'));
    const loaders = prepareAccountForSync.mock.calls.map(([params]) => params.loadMonarchAccounts);
    expect(loaders[0]).toEqual(expect.any(Function));
    expect(loaders[1]).toBe(loaders[0]);
  });

  it('uses the same title for one account', async () => {
    await run(accountsToSync('a'));
    expect(showProgressDialog.mock.calls[0][1]).toBe('Syncing Test Bank');
  });

  it('counts skipped accounts and leaves them out of the dialog', async () => {
    prepareAccountForSync.mockImplementation(async ({ account }) =>
      account.accountId === 'b' ? { skipped: true } : prepared(account.accountId),
    );
    const result = await run(accountsToSync('a', 'b'));
    expect(result).toMatchObject({ success: 1, skipped: 1 });
    expect(showProgressDialog.mock.calls[0][0].map((item) => item.key)).toEqual(['a']);
    expect(dialog.showSummary).toHaveBeenCalledWith({ success: 1, failed: 0, skipped: 1 });
  });

  it('lists skipped accounts and account types when the integration asks for it', async () => {
    prepareAccountForSync.mockImplementation(async ({ account }) =>
      account.accountId === 'a' ? { skipped: true } : prepared(account.accountId),
    );
    await syncAccountsTogether({
      integrationId: 'test',
      manifest: {
        ...manifest,
        accountTypeLabel: ({ accountId }) => `Type ${accountId}`,
        uiExtensions: { showSkippedAccounts: true },
      },
      hooks: {},
      source: SOURCE,
      api: {},
      accounts: accountsToSync('a', 'b'),
    });
    expect(showProgressDialog.mock.calls[0][0].map(({ key, typeLabel }) => [key, typeLabel])).toEqual([
      ['b', 'Type b'],
      ['a', 'Type a'],
    ]);
    expect(dialog.updateProgress).toHaveBeenCalledWith('a', 'skipped', 'Sync turned off');
    expect(syncAccount).toHaveBeenCalledTimes(1);
  });

  it('shows no dialog when every account is skipped', async () => {
    prepareAccountForSync.mockResolvedValue({ skipped: true });
    expect(await run(accountsToSync('a', 'b'))).toMatchObject({ skipped: 2, success: 0 });
    expect(showProgressDialog).not.toHaveBeenCalled();
    expect(syncAccount).not.toHaveBeenCalled();
  });

  it('stops before syncing anything when mapping is cancelled', async () => {
    prepareAccountForSync.mockImplementation(async ({ account }) =>
      account.accountId === 'b' ? { cancelled: true, message: 'Cancelled' } : prepared(account.accountId),
    );
    const result = await run(accountsToSync('a', 'b', 'c'));
    expect(result.cancelled).toBe(true);
    expect(prepareAccountForSync).toHaveBeenCalledTimes(2);
    expect(showProgressDialog).not.toHaveBeenCalled();
    expect(syncAccount).not.toHaveBeenCalled();
  });

  it('keeps going when one account fails', async () => {
    syncAccount.mockImplementation(async ({ account }) =>
      account.accountId === 'a' ? { success: false, message: 'boom' } : { success: true },
    );
    const result = await run(accountsToSync('a', 'b'));
    expect(result).toMatchObject({ success: 1, failed: 1, cancelled: false });
    expect(syncAccount).toHaveBeenCalledTimes(2);
    expect(dialog.showSummary).toHaveBeenCalledWith({ success: 1, failed: 1, skipped: 0 });
  });

  it('stops after the current account when the user cancels the sync', async () => {
    syncAccount.mockImplementation(async ({ account }) => {
      if (account.accountId === 'a') {
        dialog.isCancelled.mockReturnValue(true);
        return { success: false, message: 'Cancelled' };
      }
      return { success: true };
    });
    const result = await run(accountsToSync('a', 'b', 'c'));
    expect(result).toMatchObject({ success: 0, failed: 0, cancelled: true });
    expect(syncAccount).toHaveBeenCalledTimes(1);
    expect(dialog.hideCancel).toHaveBeenCalledTimes(1);
    expect(dialog.showSummary).toHaveBeenCalledTimes(1);
  });

  it('ignores accounts without an id', async () => {
    await run([{ account: {}, accountDisplayName: 'No id' }, ...accountsToSync('a')]);
    expect(prepareAccountForSync).toHaveBeenCalledTimes(1);
  });
});
