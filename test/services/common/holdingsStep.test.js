/**
 * Tests for the holdings step of the modular sync orchestrator.
 */

import {
  executeHoldingsStep,
  HOLDINGS_STEP_KEY,
  isHoldingsStepEnabled,
  tracksHoldings,
} from '../../../src/services/common/holdingsStep';
import monarchApi from '../../../src/api/monarch';
import accountService from '../../../src/services/common/accountService';
import { processAccountPositions } from '../../../src/services/common/holdingsSync';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn() }));
vi.mock('../../../src/api/monarch', () => ({ default: { getFilteredAccounts: vi.fn() } }));
vi.mock('../../../src/services/common/accountService', () => ({ default: { updateAccountInList: vi.fn() } }));
vi.mock('../../../src/services/common/holdingsSync', () => ({ processAccountPositions: vi.fn() }));

const holdingsHooks = { getPositionKey: vi.fn() };
const progressDialog = () => ({ updateStepStatus: vi.fn() });
const params = (overrides = {}) => ({
  integrationId: 'test',
  accountId: 'acc-1',
  monarchAccountId: 'm-1',
  api: {},
  hooks: { fetchPositions: vi.fn(async () => [{ key: 'A' }]), holdingsHooks },
  progressDialog: progressDialog(),
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  monarchApi.getFilteredAccounts.mockResolvedValue([]);
});

describe('isHoldingsStepEnabled', () => {
  it('needs the capability and both hooks', () => {
    const hooks = { fetchPositions: vi.fn(), holdingsHooks };
    expect(isHoldingsStepEnabled({ hasHoldings: true }, hooks)).toBe(true);
    expect(isHoldingsStepEnabled({ hasHoldings: false }, hooks)).toBe(false);
    expect(isHoldingsStepEnabled({ hasHoldings: true }, { holdingsHooks })).toBe(false);
    expect(isHoldingsStepEnabled({ hasHoldings: true }, { fetchPositions: vi.fn() })).toBe(false);
    expect(isHoldingsStepEnabled(undefined, undefined)).toBe(false);
  });
});

describe('tracksHoldings', () => {
  it('rejects only manual accounts that track balance only', () => {
    expect(tracksHoldings({ isManual: true, manualInvestmentsTrackingMethod: 'holdings' })).toBe(true);
    expect(tracksHoldings({ isManual: true, manualInvestmentsTrackingMethod: 'balances' })).toBe(false);
    expect(tracksHoldings({ isManual: true })).toBe(false);
    expect(tracksHoldings({ isManual: false })).toBe(true);
    expect(tracksHoldings({ id: 'm-1' })).toBe(true);
    expect(tracksHoldings(null)).toBe(true);
  });
});

describe('executeHoldingsStep', () => {
  it('skips a balance-only Monarch account without fetching positions', async () => {
    const p = params({ monarchAccount: { id: 'm-1', isManual: true, manualInvestmentsTrackingMethod: null } });
    expect(await executeHoldingsStep(p)).toBeNull();
    expect(monarchApi.getFilteredAccounts).not.toHaveBeenCalled();
    expect(p.hooks.fetchPositions).not.toHaveBeenCalled();
    expect(processAccountPositions).not.toHaveBeenCalled();
    expect(p.progressDialog.updateStepStatus).toHaveBeenCalledWith(
      'acc-1',
      HOLDINGS_STEP_KEY,
      'skipped',
      'Monarch account tracks balance only',
    );
  });

  it('refreshes missing Monarch tracking metadata and skips balance-only accounts', async () => {
    monarchApi.getFilteredAccounts.mockResolvedValue([
      { id: 'm-1', displayName: 'TD RRSP', isManual: true, manualInvestmentsTrackingMethod: null },
    ]);
    const p = params({ monarchAccount: { id: 'm-1', displayName: 'TD RRSP' } });
    expect(await executeHoldingsStep(p)).toBeNull();
    expect(monarchApi.getFilteredAccounts).toHaveBeenCalledWith({});
    expect(accountService.updateAccountInList).toHaveBeenCalledWith('test', 'acc-1', {
      monarchAccount: { id: 'm-1', displayName: 'TD RRSP', isManual: true, manualInvestmentsTrackingMethod: null },
    });
    expect(p.hooks.fetchPositions).not.toHaveBeenCalled();
    expect(p.progressDialog.updateStepStatus).toHaveBeenCalledWith(
      'acc-1',
      HOLDINGS_STEP_KEY,
      'skipped',
      'Monarch account tracks balance only',
    );
  });

  it('refreshes manual account missing tracking method and syncs when Monarch tracks holdings', async () => {
    monarchApi.getFilteredAccounts.mockResolvedValue([
      { id: 'm-1', displayName: 'TD RRSP', isManual: true, manualInvestmentsTrackingMethod: 'holdings' },
    ]);
    processAccountPositions.mockResolvedValue({ success: true, positionsProcessed: 1, positionsSkipped: 0 });
    const p = params({ monarchAccount: { id: 'm-1', isManual: true } });
    const result = await executeHoldingsStep(p);
    expect(result.positionsProcessed).toBe(1);
    expect(accountService.updateAccountInList).toHaveBeenCalledWith('test', 'acc-1', {
      monarchAccount: {
        id: 'm-1',
        displayName: 'TD RRSP',
        isManual: true,
        manualInvestmentsTrackingMethod: 'holdings',
      },
    });
  });

  it('skips Monarch account refresh for non-manual accounts and falls back on refresh errors', async () => {
    processAccountPositions.mockResolvedValue({ success: true, positionsProcessed: 1, positionsSkipped: 0 });
    const nonManual = params({ monarchAccount: { id: 'm-1', isManual: false } });
    await executeHoldingsStep(nonManual);
    expect(monarchApi.getFilteredAccounts).not.toHaveBeenCalled();

    monarchApi.getFilteredAccounts.mockRejectedValueOnce(new Error('network down'));
    const uncached = params({ monarchAccount: { id: 'm-1' } });
    const result = await executeHoldingsStep(uncached);
    expect(result.positionsProcessed).toBe(1);
  });

  it('fetches positions and hands them to the holdings orchestrator', async () => {
    processAccountPositions.mockResolvedValue({ success: true, positionsProcessed: 1, positionsSkipped: 0 });
    const p = params();
    const result = await executeHoldingsStep(p);

    expect(p.hooks.fetchPositions).toHaveBeenCalledWith(p.api, 'acc-1');
    expect(processAccountPositions).toHaveBeenCalledWith(
      'test',
      'acc-1',
      'm-1',
      [{ key: 'A' }],
      holdingsHooks,
      expect.objectContaining({ updateStatus: expect.any(Function) }),
      { removeMissing: true },
    );
    expect(result.positionsProcessed).toBe(1);

    // The progress adapter reports on the holdings step.
    processAccountPositions.mock.calls[0][5].updateStatus('processing', 'x');
    expect(p.progressDialog.updateStepStatus).toHaveBeenCalledWith('acc-1', HOLDINGS_STEP_KEY, 'processing', 'x');
  });

  it('reports skipped positions in the final status', async () => {
    processAccountPositions.mockResolvedValue({ success: true, positionsProcessed: 2, positionsSkipped: 1 });
    const p = params();
    await executeHoldingsStep(p);
    expect(p.progressDialog.updateStepStatus).toHaveBeenLastCalledWith(
      'acc-1',
      HOLDINGS_STEP_KEY,
      'success',
      '2 synced, 1 skipped',
    );
  });

  it.each([
    [1, '1 synced\nCash: down'],
    [0, 'Cash: down'],
  ])(
    'keeps other holdings and reports the error when only some positions were loaded (%i synced)',
    async (positionsProcessed, message) => {
      processAccountPositions.mockResolvedValue({ success: true, positionsProcessed, positionsSkipped: 0 });
      const p = params({
        hooks: { fetchPositions: async () => ({ positions: [{ key: 'A' }], error: 'Cash: down' }), holdingsHooks },
      });
      expect(await executeHoldingsStep(p)).toMatchObject({ success: false, error: 'Cash: down' });
      expect(processAccountPositions.mock.calls[0][3]).toEqual([{ key: 'A' }]);
      expect(processAccountPositions.mock.calls[0][6]).toEqual({ removeMissing: false });
      expect(p.progressDialog.updateStepStatus).toHaveBeenLastCalledWith('acc-1', HOLDINGS_STEP_KEY, 'error', message);
    },
  );

  it('succeeds without removing holdings when the partial list has no error', async () => {
    processAccountPositions.mockResolvedValue({ success: true, positionsProcessed: 1, positionsSkipped: 0 });
    const p = params({ hooks: { fetchPositions: async () => ({ positions: [{ key: 'A' }] }), holdingsHooks } });
    expect(await executeHoldingsStep(p)).toMatchObject({ success: true });
    expect(processAccountPositions.mock.calls[0][6]).toEqual({ removeMissing: false });
  });

  it('reports a fetch failure on the step without throwing', async () => {
    const p = params({
      hooks: {
        fetchPositions: vi.fn(async () => {
          throw new Error('boom');
        }),
        holdingsHooks,
      },
    });
    await expect(executeHoldingsStep(p)).resolves.toBeNull();
    expect(p.progressDialog.updateStepStatus).toHaveBeenLastCalledWith('acc-1', HOLDINGS_STEP_KEY, 'error', 'boom');
    expect(processAccountPositions).not.toHaveBeenCalled();
  });

  it('skips when the hooks are missing', async () => {
    const p = params({ hooks: {} });
    await expect(executeHoldingsStep(p)).resolves.toBeNull();
    expect(p.progressDialog.updateStepStatus).toHaveBeenCalledWith(
      'acc-1',
      HOLDINGS_STEP_KEY,
      'skipped',
      'Not available',
    );
  });
});
