/**
 * @vitest-environment jsdom
 *
 * The uiManager rebuilds its container while a sync runs, so the busy state of
 * the sync buttons must outlive the button that started the sync.
 */

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
  calculateFromDateWithLookback: vi.fn(() => '2026-01-01'),
  getTodayLocal: vi.fn(() => '2026-01-31'),
  formatDate: vi.fn(() => '2026-01-01'),
}));

vi.mock('../../../src/core/config', () => ({
  STORAGE: { DEVELOPMENT_MODE: 'development_mode' },
}));

vi.mock('../../../src/core/state', () => ({
  default: {
    getState: vi.fn(() => ({ currentAccount: { id: 'acc1', nickname: 'TFSA' } })),
  },
}));

vi.mock('../../../src/ui/toast', () => ({
  default: { show: vi.fn() },
}));

vi.mock('../../../src/ui/components/monarchLoginLink', () => ({
  ensureMonarchAuthentication: vi.fn(async () => true),
}));

vi.mock('../../../src/ui/components/progressDialog', () => ({
  showProgressDialog: vi.fn(() => ({
    onCancel: vi.fn(),
    showSummary: vi.fn(),
    hideCancel: vi.fn(),
  })),
}));

vi.mock('../../../src/services/questrade/sync', () => ({
  default: { syncAccountToMonarch: vi.fn() },
  syncAllAccountsToMonarch: vi.fn(),
}));

vi.mock('../../../src/services/questrade/transactions', () => ({
  uploadAllAccountsActivityToMonarch: vi.fn(),
  uploadSingleAccountActivityToMonarch: vi.fn(),
}));

vi.mock('../../../src/services/questrade/balance', () => ({
  getAccountCreationDate: vi.fn(),
  uploadFullBalanceHistoryForAccount: vi.fn(),
  uploadFullBalanceHistoryForAllAccounts: vi.fn(),
}));

vi.mock('../../../src/ui/components/datePicker', () => ({
  showDatePickerPromise: vi.fn(),
}));

globalThis.GM_getValue = vi.fn(() => null);
globalThis.GM_setValue = vi.fn();

import uploadButton, { isQuestradeSyncRunning } from '../../../src/ui/questrade/components/uploadButton';
import syncService, { syncAllAccountsToMonarch } from '../../../src/services/questrade/sync';
import toast from '../../../src/ui/toast';
import { ensureMonarchAuthentication } from '../../../src/ui/components/monarchLoginLink';

/** Let the async click handler run until it awaits the sync. */
async function flushAsync() {
  for (let i = 0; i < 6; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** A promise the test settles by hand. */
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const ACCOUNTS = [{ id: '1' }, { id: '2' }];

describe('Questrade sync button busy state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('bulk button shows busy, a rebuilt one stays busy, and it is reset when the sync ends', async () => {
    const sync = deferred();
    syncAllAccountsToMonarch.mockReturnValueOnce(sync.promise);
    const button = uploadButton.createBulkUploadButton(ACCOUNTS);

    button.click();
    await flushAsync();

    expect(isQuestradeSyncRunning()).toBe(true);
    expect(button.textContent).toBe('Syncing...');
    expect(button.disabled).toBe(true);
    expect(button.style.backgroundColor).toContain('--ads-color-primary-200');

    const rebuilt = uploadButton.createBulkUploadButton(ACCOUNTS);
    expect(rebuilt.textContent).toBe('Syncing...');
    expect(rebuilt.disabled).toBe(true);

    sync.resolve();
    await flushAsync();

    expect(isQuestradeSyncRunning()).toBe(false);
    expect(rebuilt.textContent).toBe('Sync All 2 Accounts');
    expect(rebuilt.disabled).toBe(false);
    expect(rebuilt.style.backgroundColor).toContain('--ads-color-primary-500');
  });

  test('bulk button is reset and the error shown when the sync throws', async () => {
    syncAllAccountsToMonarch.mockRejectedValueOnce(new Error('boom'));
    const button = uploadButton.createBulkUploadButton(ACCOUNTS);

    button.click();
    await flushAsync();

    expect(toast.show).toHaveBeenCalledWith('Error: boom', 'error');
    expect(button.textContent).toBe('Sync All 2 Accounts');
    expect(button.disabled).toBe(false);
  });

  test('does not go busy when Monarch login is cancelled', async () => {
    ensureMonarchAuthentication.mockResolvedValueOnce(false);
    const button = uploadButton.createBulkUploadButton(ACCOUNTS);

    button.click();
    await flushAsync();

    expect(syncAllAccountsToMonarch).not.toHaveBeenCalled();
    expect(button.textContent).toBe('Sync All 2 Accounts');
    expect(button.disabled).toBe(false);
  });

  test('single-account button shows busy until the sync ends', async () => {
    const sync = deferred();
    syncService.syncAccountToMonarch.mockReturnValueOnce(sync.promise);
    const button = uploadButton.createSingleAccountUploadButton('acc1', 'TFSA');

    button.click();
    await flushAsync();

    expect(button.textContent).toBe('Syncing...');
    expect(button.disabled).toBe(true);

    sync.resolve();
    await flushAsync();

    expect(button.textContent).toBe('Upload TFSA to Monarch');
    expect(button.disabled).toBe(false);
  });

  test('a relabel while busy waits until the sync ends', async () => {
    const sync = deferred();
    syncService.syncAccountToMonarch.mockReturnValueOnce(sync.promise);
    const button = uploadButton.createSingleAccountUploadButton('acc1', 'Loading...');

    button.click();
    await flushAsync();
    uploadButton.setSyncButtonIdleLabel(button, 'Upload TFSA to Monarch');
    expect(button.textContent).toBe('Syncing...');

    sync.resolve();
    await flushAsync();
    expect(button.textContent).toBe('Upload TFSA to Monarch');
  });

  test('a relabel while idle shows at once', () => {
    const button = uploadButton.createSingleAccountUploadButton('acc1', 'Loading...');

    uploadButton.setSyncButtonIdleLabel(button, 'Upload TFSA to Monarch');

    expect(button.textContent).toBe('Upload TFSA to Monarch');
  });

  test('single-account failure resets the button and shows the error', async () => {
    syncService.syncAccountToMonarch.mockRejectedValueOnce(new Error('boom'));
    const button = uploadButton.createSingleAccountUploadButton('acc1', 'TFSA');

    button.click();
    await flushAsync();

    expect(toast.show).toHaveBeenCalledWith('Sync failed: boom', 'error');
    expect(button.textContent).toBe('Upload TFSA to Monarch');
    expect(button.disabled).toBe(false);
  });
});
