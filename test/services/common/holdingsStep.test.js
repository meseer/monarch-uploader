/**
 * Tests for the holdings step of the modular sync orchestrator.
 */

import {
  executeHoldingsStep, HOLDINGS_STEP_KEY, isHoldingsStepEnabled, tracksHoldings,
} from '../../../src/services/common/holdingsStep';
import { processAccountPositions } from '../../../src/services/common/holdingsSync';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn() }));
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

beforeEach(() => vi.clearAllMocks());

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
    expect(p.hooks.fetchPositions).not.toHaveBeenCalled();
    expect(processAccountPositions).not.toHaveBeenCalled();
    expect(p.progressDialog.updateStepStatus).toHaveBeenCalledWith('acc-1', HOLDINGS_STEP_KEY, 'skipped', 'Monarch account tracks balance only');
  });

  it('fetches positions and hands them to the holdings orchestrator', async () => {
    processAccountPositions.mockResolvedValue({ success: true, positionsProcessed: 1, positionsSkipped: 0 });
    const p = params();
    const result = await executeHoldingsStep(p);

    expect(p.hooks.fetchPositions).toHaveBeenCalledWith(p.api, 'acc-1');
    expect(processAccountPositions).toHaveBeenCalledWith(
      'test', 'acc-1', 'm-1', [{ key: 'A' }], holdingsHooks, expect.objectContaining({ updateStatus: expect.any(Function) }),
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
    expect(p.progressDialog.updateStepStatus).toHaveBeenLastCalledWith('acc-1', HOLDINGS_STEP_KEY, 'success', '2 synced, 1 skipped');
  });

  it('reports a fetch failure on the step without throwing', async () => {
    const p = params({ hooks: { fetchPositions: vi.fn(async () => { throw new Error('boom'); }), holdingsHooks } });
    await expect(executeHoldingsStep(p)).resolves.toBeNull();
    expect(p.progressDialog.updateStepStatus).toHaveBeenLastCalledWith('acc-1', HOLDINGS_STEP_KEY, 'error', 'boom');
    expect(processAccountPositions).not.toHaveBeenCalled();
  });

  it('skips when the hooks are missing', async () => {
    const p = params({ hooks: {} });
    await expect(executeHoldingsStep(p)).resolves.toBeNull();
    expect(p.progressDialog.updateStepStatus).toHaveBeenCalledWith('acc-1', HOLDINGS_STEP_KEY, 'skipped', 'Not available');
  });
});
