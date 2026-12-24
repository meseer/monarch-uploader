/** Generic UI Manager: asking about missing accounts, and uploading from a chosen date. */

import toast from '../../../src/ui/toast';
import { initGenericUI } from '../../../src/ui/generic/uiManager';
import { syncAccountsTogether } from '../../../src/services/common/multiAccountSync';
import { handleMissingAccounts } from '../../../src/services/common/missingAccounts';
import { showDatePickerPromise } from '../../../src/ui/components/datePicker';

vi.mock('../../../src/ui/toast', () => ({ default: { show: vi.fn() } }));
vi.mock('../../../src/services/common/multiAccountSync', () => ({ syncAccountsTogether: vi.fn() }));
vi.mock('../../../src/services/common/missingAccounts', () => ({ handleMissingAccounts: vi.fn() }));
vi.mock('../../../src/ui/components/datePicker', () => ({ showDatePickerPromise: vi.fn() }));
vi.mock('../../../src/ui/components/settingsModal', () => ({ showSettingsModal: vi.fn() }));
vi.mock('../../../src/services/auth', () => ({
  default: { getMonarchCredentials: vi.fn(() => ({ csrfToken: 'test' })) },
}));

const ACCOUNTS = [{ accountId: 'a', displayName: 'A' }];
let nextId = 0;

async function show({ accounts = ACCOUNTS, uiExtensions, syncHooks = {} } = {}) {
  nextId += 1;
  const id = `missing-${nextId}`;
  const api = { getAccountsSummary: vi.fn().mockResolvedValue(accounts), checkConnection: vi.fn().mockResolvedValue() };
  await initGenericUI({
    manifest: { id, displayName: 'Test Bank', accountKeyName: 'testAccount', uiExtensions },
    injectionPoint: {
      containerId: `monarch-uploader-${id}`,
      selectors: [{ selector: '#content', insertMethod: 'prepend' }],
      isSPA: true,
      pageModes: [{ id: 'all', urlPattern: /\//, uiType: 'all-accounts' }],
      skipPatterns: [],
    },
    api,
    syncHooks,
  });
  return { api, id };
}
const button = () => document.getElementById('generic-upload-button');
const fromDateButton = () => document.getElementById('generic-upload-from-date-button');
const idle = () => vi.waitFor(() => expect(button().disabled).toBe(false));

beforeEach(() => {
  document.body.innerHTML = '<div id="content"></div>';
  vi.clearAllMocks();
  handleMissingAccounts.mockResolvedValue(false);
  syncAccountsTogether.mockResolvedValue({ success: 1, failed: 0, skipped: 0, cancelled: false });
});

describe('missing accounts', () => {
  const describeMissingAccounts = vi.fn().mockResolvedValue({ title: 'T' });
  const syncHooks = { describeMissingAccounts };

  it('asks about them from a fresh account list before every upload', async () => {
    const { api, id } = await show({ syncHooks });
    button().click();
    await vi.waitFor(() => expect(syncAccountsTogether).toHaveBeenCalledTimes(1));
    await idle();
    button().click();
    await vi.waitFor(() => expect(syncAccountsTogether).toHaveBeenCalledTimes(2));

    expect(api.getAccountsSummary).toHaveBeenCalledTimes(2);
    const params = handleMissingAccounts.mock.calls[0][0];
    expect(params).toMatchObject({ integrationId: id, accountKeyName: 'testAccount', listed: ACCOUNTS });
    await params.describe();
    expect(describeMissingAccounts).toHaveBeenCalledWith(api, ACCOUNTS);
  });

  it('finishes quietly when the user was asked and no account is left', async () => {
    handleMissingAccounts.mockResolvedValue(true);
    await show({ accounts: [], syncHooks });
    button().click();
    await vi.waitFor(() => expect(handleMissingAccounts).toHaveBeenCalled());
    await idle();
    expect(syncAccountsTogether).not.toHaveBeenCalled();
    expect(toast.show).not.toHaveBeenCalledWith(expect.anything(), 'error');
  });

  it('says so when there are no accounts at all', async () => {
    await show({ accounts: [], syncHooks });
    button().click();
    await vi.waitFor(() => expect(toast.show).toHaveBeenCalledWith('No Test Bank accounts found.', 'error'));
  });

  it('is left out for integrations without the hook', async () => {
    await show();
    button().click();
    await vi.waitFor(() => expect(syncAccountsTogether).toHaveBeenCalled());
    expect(handleMissingAccounts).not.toHaveBeenCalled();
  });
});

describe('upload from a date', () => {
  it('is only offered where the manifest asks for it', async () => {
    await show();
    expect(fromDateButton()).toBeNull();
  });

  it('syncs from the picked date', async () => {
    showDatePickerPromise.mockResolvedValue('2026-08-01');
    await show({ uiExtensions: { uploadFromDate: true } });
    fromDateButton().click();
    await vi.waitFor(() => expect(syncAccountsTogether).toHaveBeenCalledWith(expect.objectContaining({ startDate: '2026-08-01' })));
  });

  it('does nothing when the date picker is cancelled', async () => {
    showDatePickerPromise.mockResolvedValue(null);
    const { api } = await show({ uiExtensions: { uploadFromDate: true } });
    fromDateButton().click();
    await vi.waitFor(() => expect(showDatePickerPromise).toHaveBeenCalled());
    expect(api.getAccountsSummary).not.toHaveBeenCalled();
    expect(syncAccountsTogether).not.toHaveBeenCalled();
  });

  it('is disabled while an upload runs', async () => {
    let finish;
    syncAccountsTogether.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await show({ uiExtensions: { uploadFromDate: true } });
    button().click();
    await vi.waitFor(() => expect(syncAccountsTogether).toHaveBeenCalled());
    expect(fromDateButton().disabled).toBe(true);
    finish({ success: 1, failed: 0, skipped: 0, cancelled: false });
    await vi.waitFor(() => expect(fromDateButton().disabled).toBe(false));
  });
});
