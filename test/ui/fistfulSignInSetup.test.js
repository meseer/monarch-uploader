import { webcrypto } from 'node:crypto';
import { getFilteredAccounts } from '../../src/api/monarchAccounts';
import { STORAGE } from '../../src/core/config';
import { getSetupOnlyOnFistful } from '../../src/core/storageAdapter';
import { clearRegistry, registerIntegration } from '../../src/core/integrationRegistry';
import questrade from '../../src/integrations/questrade/manifest';
import { hasSetupKey, turnOffSetupCopy } from '../../src/services/setup/setupSession';
import { offerFistfulBeforeFirstSync, showFistfulDuringSync } from '../../src/ui/components/fistfulOffer';
import { renderFistfulSection } from '../../src/ui/components/settingsModalFistful';
import { offerSetupCopyBeforeSync, openSetupBeforeSync } from '../../src/ui/components/setupCopy';
import { createFakeFistful } from '../helpers/fakeFistful';

vi.mock('../../src/api/monarchAccounts', async (load) => ({ ...(await load()), getFilteredAccounts: vi.fn() }));
vi.mock('../../src/ui/toast', () => ({ default: { show: vi.fn() } }));

const byId = (id) => document.getElementById(id);
const press = (id) => byId(id).click();
const SAM = {
  person: { id: 'sam', name: 'Sam Maple' },
  browser: { id: 'browser', label: 'Firefox', expiresAt: '2099-01-01T00:00:00.000Z' },
};
const ACCOUNTS =
  '[{"questradeAccount":{"id":"1"},"monarchAccount":{"id":"m1","displayName":"My account"},"syncEnabled":true}]';

/** Signing in brings the setup along: one press here, one window, and no question after it */
describe('signing in with a setup on Fistful', () => {
  let fistful;
  let browser;
  let addresses;
  let keyWindow;

  beforeAll(() => vi.stubGlobal('crypto', webcrypto));
  afterAll(() => vi.unstubAllGlobals());

  const useBrowser = (stored) => {
    document.body.innerHTML = '';
    browser = { ...stored };
    fistful.use(browser);
    turnOffSetupCopy();
    fistful.state.connection = null;
  };

  beforeEach(() => {
    getFilteredAccounts.mockReset().mockResolvedValue([{ id: 'm1' }]);
    clearRegistry();
    registerIntegration({ manifest: questrade, api: {}, auth: {}, injectionPoint: {} });
    fistful = createFakeFistful();
    useBrowser({ questrade_accounts_list: ACCOUNTS });
    addresses = [];
    keyWindow = { close: vi.fn() };
    window.open = vi.fn((address) => {
      addresses.push(address);
      return keyWindow;
    });
  });

  const wait = (check) =>
    vi.waitFor(
      () => {
        if (!check()) throw new Error('not yet');
      },
      { timeout: 6000 },
    );
  const signedIn = (more = { setup: true }) => {
    fistful.state.connection = structuredClone({ ...SAM, ...more });
  };
  /** The user signs in there, and the window leaves the key */
  const finishInWindow = () => {
    signedIn();
    fistful.finishInWindow(addresses.at(-1));
  };
  /** What a sync asks before it starts */
  const startSync = async () => {
    await offerFistfulBeforeFirstSync();
    await offerSetupCopyBeforeSync();
    return openSetupBeforeSync();
  };

  it('saves the setup of the first browser', async () => {
    const sync = startSync();
    await wait(() => byId('fistful-first-offer-sign-in'));
    press('fistful-first-offer-sign-in');
    expect(addresses[0]).toMatch(/^https:\/\/fistful\.app\/connect#[0-9a-f]{64}$/);
    finishInWindow();
    expect(await sync).toBe(true);
    expect(fistful.parts.size).toBeGreaterThan(0);
    expect(keyWindow.close).toHaveBeenCalled();
    expect(addresses).toHaveLength(1);
  });

  it('brings the setup to a new browser with just the passkey', async () => {
    const first = startSync();
    await wait(() => byId('fistful-first-offer-sign-in'));
    press('fistful-first-offer-sign-in');
    finishInWindow();
    await first;

    useBrowser({});
    const second = startSync();
    await wait(() => byId('fistful-first-offer-passkey'));
    press('fistful-first-offer-passkey');
    expect(addresses.at(-1)).toMatch(/^https:\/\/fistful\.app\/connect\?with=passkey#[0-9a-f]{64}$/);
    finishInWindow();
    expect(await second).toBe(true);
    expect(JSON.parse(browser.questrade_accounts_list)[0].monarchAccount.id).toBe('m1');
    expect(addresses).toHaveLength(2);
  });

  it('tries again by itself when the setup could not be saved the first time', async () => {
    const sync = startSync();
    await wait(() => byId('fistful-first-offer-sign-in'));
    press('fistful-first-offer-sign-in');
    let failures = 0;
    fistful.state.before = (what) => {
      if (what !== 'GET setup' || failures) return;
      failures += 1;
      throw new Error('broken');
    };
    finishInWindow();
    expect(await sync).toBe(true);
    expect(failures).toBe(1);
    expect(fistful.parts.size).toBeGreaterThan(0);
    expect(browser[STORAGE.FISTFUL_SETUP_OFFER_DONE]).toBe(true);
  });

  it('keeps the window open until the key has come, and opens it again with the same choice', async () => {
    const sync = startSync();
    await wait(() => byId('fistful-first-offer-passkey'));
    press('fistful-first-offer-passkey');
    signedIn();
    await wait(() => browser[STORAGE.FISTFUL_ENABLED]);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(keyWindow.close).not.toHaveBeenCalled();
    press('fistful-first-offer-again');
    expect(addresses[1]).toContain('?with=passkey#');
    finishInWindow();
    expect(await sync).toBe(true);
  });

  it('waits for no key when Fistful does not keep setups for this person', async () => {
    const sync = startSync();
    await wait(() => byId('fistful-first-offer-sign-in'));
    press('fistful-first-offer-sign-in');
    signedIn({});
    expect(await sync).toBe(true);
    expect(fistful.parts.size).toBe(0);
    expect(keyWindow.close).toHaveBeenCalled();
  });

  it('asks before it uses the setup of another Monarch household', async () => {
    const first = startSync();
    await wait(() => byId('fistful-first-offer-sign-in'));
    press('fistful-first-offer-sign-in');
    finishInWindow();
    await first;

    useBrowser({});
    getFilteredAccounts.mockResolvedValue([{ id: 'someone-elses' }]);
    const second = startSync();
    await wait(() => byId('fistful-first-offer-passkey'));
    press('fistful-first-offer-passkey');
    finishInWindow();
    await wait(() => byId('setup-copy-offer-skip'));
    expect(byId('fistful-status').textContent).toContain('not in this Monarch household');
    press('setup-copy-offer-skip');
    expect(await second).toBe(true);
    expect(browser.questrade_accounts_list).toBeUndefined();
    // Not now also means: do not take it in by itself later
    expect(hasSetupKey()).toBe(false);
  });

  it('turns the copy on from the settings as well', async () => {
    renderFistfulSection(document.body);
    press('fistful-passkey-button');
    expect(addresses[0]).toContain('?with=passkey#');
    finishInWindow();
    await wait(() => byId('setup-copy-turn-off'));
    expect(fistful.parts.size).toBeGreaterThan(0);
  });

  it.each(['fistful-sign-in-button', 'fistful-passkey-button'])(
    'leaves the copy off for somebody who turned it off (%s)',
    async (button) => {
      renderFistfulSection(document.body);
      press('fistful-sign-in-button');
      finishInWindow();
      await wait(() => byId('setup-copy-turn-off'));
      await wait(() => getSetupOnlyOnFistful());
      press('setup-copy-turn-off');
      await wait(() => byId('setup-leave-keep'));
      press('setup-leave-keep');
      await wait(() => byId('setup-copy-turn-on'));

      // The sign-in ends by itself, and the page is loaded again
      document.body.innerHTML = '';
      fistful.state.connection = null;
      renderFistfulSection(document.body);
      await wait(() => byId(button));
      press(button);
      expect(addresses.at(-1)).not.toContain('#');
      signedIn();
      await wait(() => byId('setup-copy-turn-on'));
      expect(hasSetupKey()).toBe(false);
      expect(byId('setup-copy-turn-off')).toBeNull();
    },
  );

  it('says before the sign-in what may be saved', async () => {
    const sync = startSync();
    await wait(() => byId('fistful-first-offer-sign-in'));
    expect(document.body.textContent).toContain('sync your settings, accounts and category mappings');
    press('fistful-first-offer-sign-in');
    finishInWindow();
    await sync;
  });

  it('leaves the setup for the next sync when one is running already', async () => {
    await showFistfulDuringSync((corner) => document.body.appendChild(corner), false);
    press('fistful-offer-sign-in');
    expect(addresses).toEqual(['https://fistful.app/connect']);
    signedIn();
    await wait(() => byId('fistful-account-button'));
    expect(fistful.parts.size).toBe(0);
  });
});
