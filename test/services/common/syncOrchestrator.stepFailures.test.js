/** Orchestrator: a failure in one step leaves the others running and the sync date in place. */

import { syncAccount } from '../../../src/services/common/syncOrchestrator';
import monarchApi from '../../../src/api/monarch';
import accountService from '../../../src/services/common/accountService';
import { executeHoldingsStep } from '../../../src/services/common/holdingsStep';
import {
  fetchMonarchPendingTransactions,
  reconcileFetchedPendingTransactions,
} from '../../../src/services/common/pendingReconciliation';
import { syncTransactionOwners } from '../../../src/services/common/ownerSync';
import { getTodayLocal } from '../../../src/core/utils';

vi.mock('../../../src/api/monarch', () => ({ default: { uploadBalance: vi.fn(), uploadTransactions: vi.fn() } }));
vi.mock('../../../src/services/common/holdingsStep', async (importOriginal) => ({
  ...(await importOriginal()),
  executeHoldingsStep: vi.fn(),
}));
vi.mock('../../../src/services/common/pendingReconciliation', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchMonarchPendingTransactions: vi.fn(),
  reconcileFetchedPendingTransactions: vi.fn(),
}));
vi.mock('../../../src/services/common/cardholders', async (importOriginal) => ({
  ...(await importOriginal()),
  getOwnerMode: vi.fn(() => 'on'),
}));
vi.mock('../../../src/services/common/ownerSync', () => ({
  syncTransactionOwners: vi.fn(),
  buildOwnerResolver: vi.fn(),
  formatOwnerSyncMessage: vi.fn(() => ''),
}));
vi.mock('../../../src/services/common/accountService', () => ({
  default: {
    getAccountData: vi.fn(),
    updateAccountInList: vi.fn(),
    incrementSyncCount: vi.fn(() => 1),
    isReadyForLegacyCleanup: vi.fn(() => false),
  },
}));

const PREVIOUS = {
  invertBalance: true,
  lastSyncDate: '2026-01-01',
  lastSyncBalance: 50,
  lastSyncBalanceDate: '2026-01-01',
  uploadedTransactions: [],
};
const down = () => vi.fn().mockRejectedValue(new Error('down'));

let stored;
let dialog;
let hooks;
let api;
let manifest;

const run = () =>
  syncAccount({
    integrationId: 'test',
    manifest,
    hooks,
    api,
    account: { accountId: 'a' },
    accountDisplayName: 'A',
    monarchAccount: { id: 'm-1' },
    fromDate: '2026-01-01',
    progressDialog: dialog,
  });
const lastStatus = (step) =>
  dialog.updateStepStatus.mock.calls
    .filter((call) => call[1] === step)
    .at(-1)
    ?.slice(2);

beforeEach(() => {
  vi.clearAllMocks();
  stored = { ...PREVIOUS };
  accountService.getAccountData.mockImplementation(() => stored);
  accountService.updateAccountInList.mockImplementation((_integration, _account, fields) => {
    stored = { ...stored, ...fields };
    return true;
  });
  monarchApi.uploadBalance.mockResolvedValue(true);
  monarchApi.uploadTransactions.mockResolvedValue(true);
  manifest = {
    id: 'test',
    displayName: 'Test',
    capabilities: { hasTransactions: true, hasHoldings: true, hasBalanceReconstruction: true },
  };
  dialog = {
    initSteps: vi.fn(),
    updateStepStatus: vi.fn(),
    updateProgress: vi.fn(),
    updateBalanceChange: vi.fn(),
    onCancel: vi.fn(),
    hideCancel: vi.fn(),
    showSummary: vi.fn(),
  };
  hooks = {
    fetchTransactions: vi.fn(async () => ({ settled: [{ id: 't-1' }], pending: [], metadata: {} })),
    processTransactions: () => ({
      settled: [{ id: 't-1', date: getTodayLocal(), merchant: 'Shop', amount: -5 }],
      pending: [],
    }),
    resolveCategories: async (transactions) => transactions,
    getSettledRefId: (tx) => tx.id,
    getPendingRefId: () => '',
    buildTransactionNotes: () => '',
    fetchPositions: vi.fn(),
    holdingsHooks: {},
  };
  api = { getBalance: vi.fn(async () => ({ currentBalance: 70 })) };
});

it('moves the date and the baseline when everything succeeds', async () => {
  expect((await run()).success).toBe(true);
  expect(stored).toMatchObject({
    lastSyncDate: getTodayLocal(),
    lastSyncBalance: 70,
    lastSyncBalanceDate: getTodayLocal(),
  });
  expect(stored.uploadedTransactions).toHaveLength(1);
});

describe('transactions cannot be fetched', () => {
  beforeEach(() => {
    hooks.fetchTransactions = down();
  });

  it('still uploads the balance and holdings, and retries the same days next time', async () => {
    expect(await run()).toEqual({
      success: false,
      message: 'Transactions: down',
      uploadedCount: 0,
      problem: 'load_transactions',
    });
    expect(monarchApi.uploadBalance).toHaveBeenCalledTimes(1);
    expect(executeHoldingsStep).toHaveBeenCalledTimes(1);
    expect(monarchApi.uploadTransactions).not.toHaveBeenCalled();
    expect(lastStatus('balance')[0]).toBe('success');
    expect(lastStatus('download')).toEqual(['error', 'down\nWill retry on the next sync']);
    expect(lastStatus('transactions')).toEqual(['skipped', 'Transactions not downloaded']);
    expect(stored.lastSyncDate).toBe('2026-01-01');
    expect(accountService.incrementSyncCount).not.toHaveBeenCalled();
  });

  it('keeps the baseline that history rebuilt from transactions starts at', async () => {
    hooks.buildBalanceHistory = vi.fn(({ previousBalance }) => [{ date: previousBalance.date, amount: 1 }]);
    await run();
    expect(hooks.buildBalanceHistory).not.toHaveBeenCalled();
    expect(monarchApi.uploadBalance).toHaveBeenCalledWith(
      'm-1',
      expect.stringContaining('70'),
      getTodayLocal(),
      getTodayLocal(),
    );
    expect(stored).toMatchObject({ lastSyncBalance: 50, lastSyncBalanceDate: '2026-01-01' });

    hooks.fetchTransactions = vi.fn(async () => ({ settled: [], pending: [], metadata: {} }));
    await run();
    expect(hooks.buildBalanceHistory).toHaveBeenCalledWith(
      expect.objectContaining({ previousBalance: { date: '2026-01-01', amount: 50 } }),
    );
    expect(stored).toMatchObject({ lastSyncBalance: 70, lastSyncBalanceDate: getTodayLocal() });
  });

  it('uploads the whole history when it does not come from transactions', async () => {
    hooks.fetchBalanceHistory = vi.fn(async () => [
      { date: '2026-01-02', amount: 60 },
      { date: '2026-01-03', amount: 70 },
    ]);
    await run();
    expect(monarchApi.uploadBalance.mock.calls[0][1]).toContain('2026-01-02');
    expect(stored.lastSyncBalance).toBe(70);
  });

  it('settles and deletes nothing in Monarch, and leaves owners for later', async () => {
    manifest.txIdPrefix = 'test-tx';
    manifest.capabilities.hasCardholders = true;
    hooks.getPendingIdFields = () => [];
    fetchMonarchPendingTransactions.mockResolvedValue({
      oldestPendingDate: null,
      monarchPendingTransactions: [{ id: 'x' }],
    });
    await run();
    expect(reconcileFetchedPendingTransactions).not.toHaveBeenCalled();
    expect(syncTransactionOwners).not.toHaveBeenCalled();
    expect(lastStatus('pending')[0]).toBe('skipped');
    expect(lastStatus('ownerSync')[0]).toBe('skipped');
  });

  it('reports both failures when the balance fails too', async () => {
    api.getBalance = down();
    expect((await run()).message).toBe('Transactions: down; Balance: down');
  });
});

describe('the balance fails', () => {
  it.each([
    [
      'cannot be loaded',
      () => {
        api.getBalance = down();
      },
      'Balance: down',
    ],
    [
      'is refused by Monarch',
      () => {
        monarchApi.uploadBalance.mockResolvedValue(false);
      },
      'Balance: Upload failed',
    ],
  ])('still uploads transactions without moving the date when it %s', async (_name, arrange, message) => {
    arrange();
    expect(await run()).toEqual({ success: false, message, uploadedCount: 1, problem: 'balance' });
    expect(stored.uploadedTransactions).toHaveLength(1);
    expect(stored).toMatchObject({ lastSyncDate: '2026-01-01', lastSyncBalanceDate: '2026-01-01' });
  });
});

it('still syncs holdings when the transaction upload fails', async () => {
  monarchApi.uploadTransactions.mockResolvedValue(false);
  expect((await run()).message).toBe('Transactions: Upload to Monarch failed');
  expect(executeHoldingsStep).toHaveBeenCalledTimes(1);
  expect(stored).toMatchObject({ lastSyncDate: '2026-01-01', uploadedTransactions: [] });
});

it('stops everything when cancelled during the fetch', async () => {
  hooks.fetchTransactions = vi.fn(async () => {
    dialog.onCancel.mock.calls[0][0]();
    throw new Error('aborted');
  });
  expect((await run()).success).toBe(false);
  expect(monarchApi.uploadBalance).not.toHaveBeenCalled();
  expect(executeHoldingsStep).not.toHaveBeenCalled();
});
