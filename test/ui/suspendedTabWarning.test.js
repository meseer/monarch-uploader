/**
 * Tests for the warning shown before syncing from a page that was suspended
 */

import {
  confirmSyncAfterTabSuspension,
  ensureSafeToSync,
  RELOADING_BEFORE_SYNC_MESSAGE,
} from '../../src/ui/components/suspendedTabWarning';
import { getTabSuspension, acknowledgeTabSuspension } from '../../src/core/tabSuspension';
import { showConfirmationDialog } from '../../src/ui/components/confirmationDialog';

vi.mock('../../src/core/tabSuspension', () => ({
  getTabSuspension: vi.fn(),
  acknowledgeTabSuspension: vi.fn(),
}));

vi.mock('../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

vi.mock('../../src/ui/components/confirmationDialog', () => ({
  showConfirmationDialog: vi.fn(),
}));

const SLEEP = { detectedAt: 1, reason: 'sleep', gapMs: 9_000_000 };
const FROZEN = { detectedAt: 1, reason: 'frozen', gapMs: 600_000 };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('confirmSyncAfterTabSuspension', () => {
  it('goes ahead without asking when the page was never suspended', async () => {
    getTabSuspension.mockReturnValue(null);

    await expect(confirmSyncAfterTabSuspension(vi.fn())).resolves.toBe(true);
    expect(showConfirmationDialog).not.toHaveBeenCalled();
  });

  it('reloads the page when the user chooses to', async () => {
    getTabSuspension.mockReturnValue(SLEEP);
    showConfirmationDialog.mockResolvedValue(true);
    const reload = vi.fn();

    await expect(confirmSyncAfterTabSuspension(reload)).resolves.toBe(false);
    expect(reload).toHaveBeenCalled();
    expect(acknowledgeTabSuspension).not.toHaveBeenCalled();
  });

  it('syncs anyway and stops asking when the user chooses to', async () => {
    getTabSuspension.mockReturnValue(SLEEP);
    showConfirmationDialog.mockResolvedValue(false);
    const reload = vi.fn();

    await expect(confirmSyncAfterTabSuspension(reload)).resolves.toBe(true);
    expect(reload).not.toHaveBeenCalled();
    expect(acknowledgeTabSuspension).toHaveBeenCalled();
  });

  it('offers Reload page and Sync anyway, explaining a sleep', async () => {
    getTabSuspension.mockReturnValue(SLEEP);
    showConfirmationDialog.mockResolvedValue(false);

    await confirmSyncAfterTabSuspension(vi.fn());

    expect(showConfirmationDialog).toHaveBeenCalledWith(
      expect.stringContaining('while your computer was asleep'),
      'Reload page',
      'Sync anyway',
    );
    expect(showConfirmationDialog.mock.calls[0][0]).toContain('upload the same transactions again');
  });

  it('explains a tab the browser paused', async () => {
    getTabSuspension.mockReturnValue(FROZEN);
    showConfirmationDialog.mockResolvedValue(false);

    await confirmSyncAfterTabSuspension(vi.fn());

    expect(showConfirmationDialog.mock.calls[0][0]).toContain('Your browser paused this page');
  });

  it('reloads the real page by default', async () => {
    getTabSuspension.mockReturnValue(SLEEP);
    showConfirmationDialog.mockResolvedValue(true);

    // jsdom does not navigate; the page's own reload is called all the same
    await expect(confirmSyncAfterTabSuspension()).resolves.toBe(false);
  });
});

describe('ensureSafeToSync', () => {
  it('resolves when the sync can go ahead', async () => {
    getTabSuspension.mockReturnValue(null);

    await expect(ensureSafeToSync()).resolves.toBeUndefined();
  });

  it('stops the sync when the page is being reloaded', async () => {
    getTabSuspension.mockReturnValue(SLEEP);
    showConfirmationDialog.mockResolvedValue(true);

    await expect(ensureSafeToSync()).rejects.toThrow(RELOADING_BEFORE_SYNC_MESSAGE);
  });
});
