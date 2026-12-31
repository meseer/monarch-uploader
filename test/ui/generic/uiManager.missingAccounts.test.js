/** Generic UI Manager: closing accounts that are no longer listed, and uploading from a chosen date. */

import toast from '../../../src/ui/toast';
import { initGenericUI } from '../../../src/ui/generic/uiManager';
import { syncAccountsTogether } from '../../../src/services/common/multiAccountSync';
import { areAllAccountsClosed, planClosures } from '../../../src/services/common/accountClosure';
import { showDatePickerPromise } from '../../../src/ui/components/datePicker';

vi.mock('../../../src/ui/toast', () => ({ default: { show: vi.fn() } }));
vi.mock('../../../src/services/common/multiAccountSync', () => ({ syncAccountsTogether: vi.fn() }));
vi.mock('../../../src/services/common/accountClosure', () => ({
  planClosures: vi.fn(),
  areAllAccountsClosed: vi.fn(() => false),
}));
vi.mock('../../../src/ui/components/datePicker', () => ({ showDatePickerPromise: vi.fn() }));
vi.mock('../../../src/ui/components/settingsModal', () => ({ showSettingsModal: vi.fn() }));
vi.mock('../../../src/services/auth', () => ({
  default: { checkMonarchAuth: vi.fn(() => ({ authenticated: true })) },
}));

const ACCOUNTS = [{ accountId: 'a', displayName: 'A' }];
let nextId = 0;

async function show({ accounts = ACCOUNTS, uiExtensions, syncHooks = {}, source, accountClosure, mode = {} } = {}) {
  nextId += 1;
  const id = `missing-${nextId}`;
  const api = { getAccountsSummary: vi.fn().mockResolvedValue(accounts), checkConnection: vi.fn().mockResolvedValue() };
  await initGenericUI({
    manifest: { id, displayName: 'Test Bank', accountKeyName: 'testAccount', uiExtensions, accountClosure },
    injectionPoint: {
      containerId: `monarch-uploader-${id}`,
      selectors: [{ selector: '#content', insertMethod: 'prepend' }],
      isSPA: true,
      pageModes: [{ id: 'all', urlPattern: /\//, uiType: 'all-accounts', ...mode }],
      skipPatterns: [],
    },
    api,
    syncHooks,
    source,
  });
  return { api, id };
}
const button = () => document.getElementById('generic-upload-button');
const fromDateButton = () => document.getElementById('generic-upload-from-date-button');
const idle = () => vi.waitFor(() => expect(button().disabled).toBe(false));

beforeEach(() => {
  document.body.innerHTML = '<div id="content"></div>';
  vi.clearAllMocks();
  planClosures.mockResolvedValue({ closing: [], keptOpen: [] });
  areAllAccountsClosed.mockReturnValue(false);
  syncAccountsTogether.mockResolvedValue({ success: 1, failed: 0, skipped: 0, closed: 0, cancelled: false });
});

describe('account closure', () => {
  const accountClosure = { finalSync: false, confirm: true, closeInMonarch: 'offer' };
  const upload = async (options) => {
    const shown = await show({ accountClosure, ...options });
    button().click();
    await vi.waitFor(() => expect(shown.api.getAccountsSummary).toHaveBeenCalled());
    await idle();
    return shown;
  };

  it('plans closures from a fresh account list before every upload', async () => {
    const describeMissingAccounts = vi.fn().mockResolvedValue({ title: 'T' });
    const plan = { closing: [{ accountId: 'gone' }], keptOpen: [] };
    planClosures.mockResolvedValue(plan);
    const { api, id } = await upload({ source: { describeMissingAccounts } });
    button().click();
    await vi.waitFor(() => expect(syncAccountsTogether).toHaveBeenCalledTimes(2));

    expect(api.getAccountsSummary).toHaveBeenCalledTimes(2);
    expect(syncAccountsTogether.mock.calls[0][0].closures).toBe(plan);
    const params = planClosures.mock.calls[0][0];
    expect(params).toMatchObject({
      integrationId: id,
      displayName: 'Test Bank',
      accountKeyName: 'testAccount',
      policy: accountClosure,
      listed: ACCOUNTS,
    });
    await params.describe();
    expect(describeMissingAccounts).toHaveBeenCalledWith(api, ACCOUNTS);
  });

  it('treats accounts listed as closed like unlisted ones', async () => {
    await upload({
      accounts: [...ACCOUNTS, { accountId: 'c', state: 'CLOSED' }],
      syncHooks: { isAccountClosed: (account) => account.state === 'CLOSED' },
    });
    expect(planClosures.mock.calls[0][0]).toMatchObject({ listed: ACCOUNTS, describe: undefined });
    expect(syncAccountsTogether.mock.calls[0][0].accounts.map(({ account }) => account.accountId)).toEqual(['a']);
  });

  it('still closes accounts when no open one is left', async () => {
    planClosures.mockResolvedValue({ closing: [{ accountId: 'gone' }], keptOpen: [] });
    await upload({ accounts: [] });
    expect(syncAccountsTogether).toHaveBeenCalledWith(expect.objectContaining({ accounts: [] }));
  });

  it.each([
    [{ keptOpen: [{ accountId: 'gone' }] }, false, 'No active Test Bank accounts to sync.', 'info'],
    [{ keptOpen: [] }, true, 'All Test Bank accounts are marked as closed. Nothing to sync.', 'info'],
    [{ keptOpen: [] }, false, 'No Test Bank accounts found.', 'error'],
  ])('says why there is nothing to sync, case %#', async (plan, allClosed, message, type) => {
    planClosures.mockResolvedValue({ closing: [], ...plan });
    areAllAccountsClosed.mockReturnValue(allClosed);
    await upload({ accounts: [] });
    expect(toast.show).toHaveBeenCalledWith(message, type);
    expect(syncAccountsTogether).not.toHaveBeenCalled();
  });

  it('is left out without a policy and on a single-account page', async () => {
    await upload({ accountClosure: undefined });
    await upload({ mode: { selectAccounts: (accounts) => accounts } });
    expect(planClosures).not.toHaveBeenCalled();
    expect(syncAccountsTogether).toHaveBeenCalledTimes(2);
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
    await vi.waitFor(() =>
      expect(syncAccountsTogether).toHaveBeenCalledWith(expect.objectContaining({ startDate: '2026-08-01' })),
    );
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
    syncAccountsTogether.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await show({ uiExtensions: { uploadFromDate: true } });
    button().click();
    await vi.waitFor(() => expect(syncAccountsTogether).toHaveBeenCalled());
    expect(fromDateButton().disabled).toBe(true);
    finish({ success: 1, failed: 0, skipped: 0, closed: 0, cancelled: false });
    await vi.waitFor(() => expect(fromDateButton().disabled).toBe(false));
  });
});
