/**
 * @vitest-environment jsdom
 *
 * The Wealthsimple card, with its real manifest and injection point, in the
 * shared UI.
 */
import { initGenericUI } from '../../../src/ui/generic/uiManager';
import { syncAccountsTogether } from '../../../src/services/common/multiAccountSync';
import { isMonarchConnected, openMonarchLoginPopup } from '../../../src/ui/components/monarchLoginLink';
import toast from '../../../src/ui/toast';
import manifest from '../../../src/integrations/wealthsimple/manifest';
import injectionPoint from '../../../src/integrations/wealthsimple/source/injectionPoint';

vi.mock('../../../src/services/common/multiAccountSync', () => ({ syncAccountsTogether: vi.fn() }));
vi.mock('../../../src/ui/toast', () => ({ default: { show: vi.fn() } }));
vi.mock('../../../src/ui/components/settingsModal', () => ({ showSettingsModal: vi.fn() }));
vi.mock('../../../src/ui/components/monarchLoginLink', () => ({
  isMonarchConnected: vi.fn(() => true),
  openMonarchLoginPopup: vi.fn(),
  signInToMonarch: vi.fn(),
}));

const ACCOUNTS = [
  { accountId: 'acct-cash', displayName: 'Chequing', type: 'CASH' },
  { accountId: 'acct-card', displayName: 'Card', type: 'CREDIT_CARD' },
  { accountId: 'acct-tfsa', displayName: 'TFSA', type: 'MANAGED_TFSA' },
];
const HOME =
  '<div id="holdings"><div><div><div><div><div role="radiogroup" aria-label="Holdings or watchlist"></div></div></div></div></div></div>';
const ACCOUNT = '<div id="actions"><div><button aria-label="Add money"></button></div></div>';

const byId = (id) => document.getElementById(id);
const button = () => byId('generic-upload-button');
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const syncedIds = () =>
  syncAccountsTogether.mock.calls.map(([{ accounts }]) => accounts.map(({ account }) => account.accountId));

let api;
let status;

/** Show a page of the site; the card is dropped with the old page, as the site does */
function show(path, html) {
  window.history.pushState({}, '', path);
  document.body.innerHTML = `<div id="main">${html}</div>`;
}

describe('Wealthsimple card', () => {
  beforeAll(async () => {
    vi.useFakeTimers();
    global.GM_getValue = vi.fn((_key, fallback) => fallback);
    status = { authenticated: true, expiresAt: new Date(Date.now() + 65 * 60000).toISOString() };
    api = {
      getAccountsSummary: vi.fn(async () => ACCOUNTS),
      checkConnection: vi.fn(async () => {
        if (!status.authenticated) throw new Error('signed out');
      }),
    };
    show('/app/home', HOME);
    await initGenericUI({ manifest, injectionPoint, api, syncHooks: {}, auth: { checkStatus: () => status } });
    await settle();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    syncAccountsTogether.mockResolvedValue({ success: 1, failed: 0, skipped: 0, closed: 0, cancelled: false });
    show('/app/home', HOME);
    await settle(1500);
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  test('syncs every account from the home page, with a fresh list each time', async () => {
    expect(byId('holdings').firstElementChild.id).toBe('monarch-uploader-wealthsimple');
    expect(button().textContent).toBe('Sync All to Monarch');

    button().click();
    await settle();
    button().click();
    await settle();

    expect(syncedIds()).toEqual([
      ['acct-cash', 'acct-card', 'acct-tfsa'],
      ['acct-cash', 'acct-card', 'acct-tfsa'],
    ]);
    expect(api.getAccountsSummary).toHaveBeenCalledTimes(2);
    expect(button().textContent).toBe('Sync All to Monarch');
  });

  test('says that it is loading the accounts until they are there', async () => {
    let answer;
    api.getAccountsSummary.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    button().click();
    await settle();
    expect(byId('sync-dialog-title').textContent).toBe('Syncing Wealthsimple');
    expect(byId('sync-dialog-status').textContent).toBe('Loading accounts');
    expect(byId('busy-overlay')).toBeNull();

    answer(ACCOUNTS);
    await settle();
    expect(byId('sync-dialog')).toBeNull();
    expect(syncAccountsTogether).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['spend-save', ['acct-cash', 'acct-card'], 'Syncing Spend & Save...'],
    ['investing', ['acct-tfsa'], 'Syncing Investing...'],
  ])('syncs only the %s accounts from the menu', async (id, expected, busyLabel) => {
    let finish;
    syncAccountsTogether.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );

    byId('generic-account-group-toggle').click();
    byId(`generic-account-group-item-${id}`).click();
    await settle();

    expect(syncedIds()).toEqual([expected]);
    expect(button().textContent).toBe(busyLabel);
    expect(byId('generic-account-group-toggle').disabled).toBe(true);

    finish({ success: 1, failed: 0, skipped: 0, closed: 0, cancelled: false });
    await settle();
    expect(byId('generic-account-group-toggle').disabled).toBe(false);
  });

  test('says when there is no account of the chosen group', async () => {
    api.getAccountsSummary.mockResolvedValueOnce([ACCOUNTS[0]]);
    byId('generic-account-group-toggle').click();
    byId('generic-account-group-item-investing').click();
    await settle();

    expect(syncAccountsTogether).not.toHaveBeenCalled();
    expect(toast.show).toHaveBeenCalledWith('No Investing accounts found', 'info');
    expect(button().disabled).toBe(false);
  });

  test('syncs the account that is open, also after moving to another one', async () => {
    show('/app/account-details/acct-cash', ACCOUNT);
    await settle(1500);
    expect(byId('actions').previousElementSibling.id).toBe('monarch-uploader-wealthsimple');
    expect(button().textContent).toBe('Sync to Monarch');
    expect(byId('generic-account-group-toggle')).toBeNull();

    button().click();
    await settle();
    window.history.pushState({}, '', '/app/account-details/acct-card');
    button().click();
    await settle();

    expect(syncedIds()).toEqual([['acct-cash'], ['acct-card']]);
  });

  test('comes back when the site drops it without navigating', async () => {
    byId('main').innerHTML = HOME;
    expect(byId('monarch-uploader-wealthsimple')).toBeNull();
    await settle(1500);
    expect(document.querySelectorAll('#monarch-uploader-wealthsimple')).toHaveLength(1);
  });

  test('asks to log in to Monarch first, and stops when that is not done', async () => {
    isMonarchConnected.mockReturnValue(false);
    button().click();
    await settle();

    expect(byId('monarch-sign-in-title').textContent).toBe('Sign in to Monarch');
    byId('monarch-sign-in-skip').click();
    await settle();
    isMonarchConnected.mockReturnValue(true);
    expect(byId('sync-dialog')).toBeNull();
    expect(syncAccountsTogether).not.toHaveBeenCalled();
    expect(button().disabled).toBe(false);
  });

  test('opens the sign-in from the Monarch status, and shows when it is done', async () => {
    isMonarchConnected.mockReturnValue(false);
    await settle(60000);
    const indicator = () => document.querySelector('.monarch-status');
    indicator().querySelector('a').click();
    isMonarchConnected.mockReturnValue(true);
    openMonarchLoginPopup.mock.calls[0][0]();
    expect(indicator().textContent).toContain('Monarch: Connected');
  });

  test('counts down the time the session has left', async () => {
    const indicator = () => document.querySelector('.institution-status').textContent;
    status = { ...status, expiresAt: new Date(Date.now() + 65 * 60000 + 30000).toISOString() };
    await settle(10000);
    expect(indicator()).toContain('Wealthsimple: Connected (expires in 1h 5m)');

    await settle(60000);
    expect(indicator()).toContain('expires in 1h 4m');
  });
});
