/** Orchestrator: balance history loaded by a hook of its own, and syncing again from a chosen date. */

import { prepareAccountForSync, syncAccount } from '../../../src/services/common/syncOrchestrator';
import { executeBalanceUploadStep } from '../../../src/services/common/balanceUpload';
import { resolveAccountMapping } from '../../../src/services/common/accountMappingResolver';
import { showDatePickerWithOptionsPromise } from '../../../src/ui/components/datePicker';
import accountService from '../../../src/services/common/accountService';
import * as utils from '../../../src/core/utils';

vi.mock('../../../src/core/utils', async (importOriginal) => ({
  ...(await importOriginal()),
  getLastUpdateDate: vi.fn(),
  calculateFromDateWithLookback: vi.fn(() => '2026-09-01'),
  saveLastUploadDate: vi.fn(),
}));
vi.mock('../../../src/services/common/accountMappingResolver', () => ({ resolveAccountMapping: vi.fn() }));
vi.mock('../../../src/ui/components/datePicker', () => ({ showDatePickerWithOptionsPromise: vi.fn() }));
vi.mock('../../../src/services/common/balanceUpload', async (importOriginal) => ({
  ...(await importOriginal()),
  executeBalanceUploadStep: vi.fn(),
}));
vi.mock('../../../src/services/common/accountService', () => ({
  default: {
    getAccountData: vi.fn(),
    updateAccountInList: vi.fn(() => true),
    incrementSyncCount: vi.fn(() => 1),
    isReadyForLegacyCleanup: vi.fn(() => false),
  },
}));

const manifest = {
  id: 'test',
  displayName: 'Test',
  capabilities: { hasTransactions: true, hasBalanceReconstruction: true },
};
const HISTORY = [
  { date: '2026-09-01', amount: 100 },
  { date: '2026-09-02', amount: 110 },
];

const buildDialog = () => ({
  initSteps: vi.fn(),
  updateStepStatus: vi.fn(),
  updateProgress: vi.fn(),
  updateBalanceChange: vi.fn(),
  onCancel: vi.fn(),
  hideCancel: vi.fn(),
  showSummary: vi.fn(),
});
const buildHooks = (fetchBalanceHistory) => ({
  fetchTransactions: vi.fn().mockResolvedValue({ settled: [], pending: [], metadata: {} }),
  processTransactions: () => ({ settled: [], pending: [] }),
  resolveCategories: async (transactions) => transactions,
  getSettledRefId: () => '',
  getPendingRefId: () => '',
  buildTransactionNotes: () => '',
  fetchBalanceHistory,
});

beforeEach(() => {
  vi.clearAllMocks();
  accountService.getAccountData.mockReturnValue({ invertBalance: true });
  executeBalanceUploadStep.mockResolvedValue({ success: true, message: 'ok' });
  resolveAccountMapping.mockResolvedValue({ monarchAccount: { id: 'm-1' } });
});

describe('fetchBalanceHistory hook', () => {
  const api = { getBalance: vi.fn() };
  let dialog;
  const run = (hooks, overrides = {}) =>
    syncAccount({
      integrationId: 'test',
      manifest,
      hooks,
      api,
      account: { accountId: 'a' },
      accountDisplayName: 'A',
      monarchAccount: { id: 'm-1' },
      fromDate: '2026-09-01',
      progressDialog: dialog,
      ...overrides,
    });

  beforeEach(() => {
    dialog = buildDialog();
    api.getBalance.mockResolvedValue({ currentBalance: 5 });
  });

  it('uploads the history and takes the last day as the current balance', async () => {
    const hook = vi.fn(async (_api, _id, _from, { onProgress }) => {
      onProgress('1 of 2');
      return HISTORY;
    });
    expect((await run(buildHooks(hook))).success).toBe(true);
    expect(hook).toHaveBeenCalledWith(
      api,
      'a',
      '2026-09-01',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(api.getBalance).not.toHaveBeenCalled();
    expect(dialog.updateStepStatus).toHaveBeenCalledWith('a', 'balance', 'processing', '1 of 2');
    expect(executeBalanceUploadStep).toHaveBeenCalledWith(
      expect.objectContaining({
        currentBalance: 110,
        balanceHistory: HISTORY,
        reconstructBalance: true,
      }),
    );
  });

  it('gives the history the sign Monarch expects', async () => {
    accountService.getAccountData.mockReturnValue({});
    await run(buildHooks(vi.fn().mockResolvedValue(HISTORY)));
    expect(executeBalanceUploadStep.mock.calls[0][0].balanceHistory.map(({ amount }) => amount)).toEqual([-100, -110]);
  });

  it('is only called on a first sync when the user wants history', async () => {
    const hook = vi.fn().mockResolvedValue(HISTORY);
    await run(buildHooks(hook), { firstSync: true, reconstructBalance: false });
    expect(hook).not.toHaveBeenCalled();
    expect(executeBalanceUploadStep).toHaveBeenCalledWith(
      expect.objectContaining({ currentBalance: 5, balanceHistory: null }),
    );

    await run(buildHooks(hook), { firstSync: true, reconstructBalance: true });
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('fails the sync without moving the last sync date when the history fails', async () => {
    const result = await run(buildHooks(vi.fn().mockRejectedValue(new Error('portal down'))));
    expect(result.success).toBe(false);
    expect(executeBalanceUploadStep).not.toHaveBeenCalled();
    expect(utils.saveLastUploadDate).not.toHaveBeenCalled();
    const updates = accountService.updateAccountInList.mock.calls.map((call) => call[2]);
    expect(updates.some((fields) => 'lastSyncDate' in fields)).toBe(false);
  });

  it('uploads nothing when the sync is cancelled while the history loads', async () => {
    const hook = vi.fn(async () => {
      dialog.onCancel.mock.calls[0][0]();
      return HISTORY;
    });
    expect((await run(buildHooks(hook))).success).toBe(false);
    expect(executeBalanceUploadStep).not.toHaveBeenCalled();
  });
});

describe('prepareAccountForSync with a start date', () => {
  const prepare = async (startDate, capabilities = manifest.capabilities) =>
    (
      await prepareAccountForSync({
        integrationId: 'test',
        manifest: { ...manifest, capabilities },
        hooks: {},
        api: {},
        account: { accountId: 'a' },
        accountDisplayName: 'A',
        startDate,
      })
    ).prepared;

  it('starts earlier than the last sync, never later', async () => {
    utils.getLastUpdateDate.mockReturnValue('2026-09-02');
    expect((await prepare('2026-08-01')).fromDate).toBe('2026-08-01');
    expect((await prepare('2026-09-05')).fromDate).toBe('2026-09-01');
    expect((await prepare(undefined)).fromDate).toBe('2026-09-01');
  });

  it('is used for a first sync without asking again, with history where supported', async () => {
    utils.getLastUpdateDate.mockReturnValue(null);
    expect(await prepare('2026-08-01')).toMatchObject({
      fromDate: '2026-08-01',
      firstSync: true,
      reconstructBalance: true,
    });
    expect(await prepare('2026-08-01', {})).toMatchObject({ reconstructBalance: false });
    expect(showDatePickerWithOptionsPromise).not.toHaveBeenCalled();
  });
});
