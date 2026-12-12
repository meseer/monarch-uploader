/**
 * @vitest-environment jsdom
 *
 * The uiManager rebuilds the upload button mid-sync (on every auth state change,
 * such as a token refresh), so the busy state must outlive the button that
 * started the sync.
 */

vi.mock('../../../src/api/wealthsimple', () => ({
  default: {
    checkAuth: vi.fn(() => ({ authenticated: true, expiresAt: '2099-01-01T00:00:00Z' })),
    fetchAccountBalances: vi.fn(async () => ({ success: true, balances: new Map([['acct-a', { balance: 100 }]]) })),
  },
}));

vi.mock('../../../src/services/wealthsimple-upload', () => ({
  uploadAllWealthsimpleAccountsToMonarch: vi.fn(),
  uploadWealthsimpleAccountToMonarchWithSteps: vi.fn(),
  buildSyncStepsForAccount: vi.fn(() => []),
}));

vi.mock('../../../src/services/wealthsimple/account', () => ({
  syncAccountListWithAPI: vi.fn(async () => [{ wealthsimpleAccount: { id: 'acct-a', nickname: 'Chequing A' } }]),
}));

vi.mock('../../../src/services/wealthsimple/balance', () => ({
  getDefaultDateRange: vi.fn(() => ({ fromDate: '2026-01-01', toDate: '2026-01-31' })),
}));

vi.mock('../../../src/ui/components/monarchLoginLink', () => ({
  ensureMonarchAuthentication: vi.fn(async () => true),
}));

vi.mock('../../../src/ui/components/progressDialog', () => ({
  showProgressDialog: vi.fn(() => ({
    onCancel: vi.fn(),
    initSteps: vi.fn(),
    showSummary: vi.fn(),
    hideCancel: vi.fn(),
  })),
}));

vi.mock('../../../src/ui/toast', () => ({
  default: { show: vi.fn() },
}));

global.GM_getValue = vi.fn();
global.GM_setValue = vi.fn();

import {
  createWealthsimpleUploadButton,
  isWealthsimpleSyncRunning,
} from '../../../src/ui/wealthsimple/components/uploadButton';
import {
  uploadAllWealthsimpleAccountsToMonarch,
  uploadWealthsimpleAccountToMonarchWithSteps,
} from '../../../src/services/wealthsimple-upload';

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
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

/** Build the button the way the uiManager does: replacing any previous one. */
function renderButton() {
  document.getElementById('wealthsimple-upload-button-container')?.remove();
  document.body.appendChild(createWealthsimpleUploadButton());
  return document.getElementById('wealthsimple-upload-button');
}

describe('Wealthsimple upload button busy state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.pushState({}, '', '/app/home');
    document.body.innerHTML = '';
  });

  test('stays busy when rebuilt mid-sync, and the rebuilt button is reset when it ends', async () => {
    const sync = deferred();
    uploadAllWealthsimpleAccountsToMonarch.mockReturnValueOnce(sync.promise);

    renderButton().click();
    await flushAsync();
    expect(isWealthsimpleSyncRunning()).toBe(true);

    const rebuilt = renderButton();
    const toggle = document.getElementById('wealthsimple-sync-group-toggle-button');
    expect(rebuilt.textContent).toBe('Syncing all...');
    expect(rebuilt.disabled).toBe(true);
    expect(toggle.disabled).toBe(true);

    sync.resolve();
    await flushAsync();

    expect(isWealthsimpleSyncRunning()).toBe(false);
    expect(rebuilt.textContent).toBe('Sync All to Monarch');
    expect(rebuilt.disabled).toBe(false);
    expect(toggle.disabled).toBe(false);
  });

  test('a rebuilt button still syncs once the busy state ends', async () => {
    const sync = deferred();
    uploadAllWealthsimpleAccountsToMonarch.mockReturnValueOnce(sync.promise);

    renderButton().click();
    await flushAsync();
    const rebuilt = renderButton();
    sync.resolve();
    await flushAsync();

    rebuilt.click();
    await flushAsync();

    expect(uploadAllWealthsimpleAccountsToMonarch).toHaveBeenCalledTimes(2);
  });

  test('shows the group being synced', async () => {
    const sync = deferred();
    uploadAllWealthsimpleAccountsToMonarch.mockReturnValueOnce(sync.promise);
    const button = renderButton();

    document.getElementById('wealthsimple-sync-group-toggle-button').click();
    document.querySelector('#wealthsimple-sync-group-menu [role="menuitem"]').click();
    await flushAsync();

    expect(button.textContent).toMatch(/^Syncing .+\.\.\.$/);
    expect(button.textContent).not.toBe('Syncing all...');
    expect(button.disabled).toBe(true);

    sync.resolve();
    await flushAsync();
    expect(button.textContent).toBe('Sync All to Monarch');
  });

  test('shows a single-account sync as busy until it ends', async () => {
    window.history.pushState({}, '', '/app/account-details/acct-a');
    const sync = deferred();
    uploadWealthsimpleAccountToMonarchWithSteps.mockReturnValueOnce(sync.promise);

    renderButton().click();
    await flushAsync();

    const rebuilt = renderButton();
    expect(rebuilt.textContent).toBe('Syncing...');
    expect(rebuilt.disabled).toBe(true);

    sync.resolve({ success: true });
    await flushAsync();

    expect(rebuilt.textContent).toBe('Sync to Monarch');
    expect(rebuilt.disabled).toBe(false);
  });

  test('resets the button when the sync fails', async () => {
    uploadAllWealthsimpleAccountsToMonarch.mockRejectedValueOnce(new Error('boom'));
    const button = renderButton();

    button.click();
    await flushAsync();

    expect(isWealthsimpleSyncRunning()).toBe(false);
    expect(button.textContent).toBe('Sync All to Monarch');
    expect(button.disabled).toBe(false);
  });
});
