import { webcrypto } from 'node:crypto';
import { STORAGE } from '../../src/core/config';
import { clearRegistry, registerIntegration } from '../../src/core/integrationRegistry';
import { setupStorage } from '../../src/core/storageAdapter';
import questrade from '../../src/integrations/questrade/manifest';
import { setSetting } from '../../src/services/common/configStore';
import { getSharedSetup, loadSetupForSync, turnOffSetupCopy, watchSetup } from '../../src/services/setup/setupSession';
import {
  createSetupCopySetting, offerSetupCopyBeforeSync, openSetupBeforeSync, openSetupForSync, saveSetupAfterSync,
} from '../../src/ui/components/setupCopy';
import toast from '../../src/ui/toast';
import { createFakeFistful } from '../helpers/fakeFistful';

vi.mock('../../src/ui/toast', () => ({ default: { show: vi.fn() } }));

const byId = (id) => document.getElementById(id);
const press = (id) => byId(id).click();
const CONNECTION = { person: { id: 'sam', name: 'Sam Maple' }, browser: { id: 'browser', label: 'Firefox', expiresAt: '2099-01-01T00:00:00.000Z' }, setup: true };

describe('setup copy', () => {
  let fistful;
  let browser;
  let addresses;
  let keyWindow;

  beforeAll(() => vi.stubGlobal('crypto', webcrypto));
  afterAll(() => vi.unstubAllGlobals());

  beforeEach(() => {
    toast.show.mockClear();
    document.body.innerHTML = '';
    clearRegistry();
    registerIntegration({ manifest: questrade, api: {}, auth: {}, injectionPoint: {} });
    fistful = createFakeFistful();
    fistful.state.connection = structuredClone(CONNECTION);
    browser = {
      [STORAGE.FISTFUL_ENABLED]: true,
      questrade_config: '{"settings":{"lookbackDays":3}}',
      questrade_accounts_list: '[{"questradeAccount":{"id":"1"},"syncEnabled":true}]',
    };
    fistful.use(browser);
    turnOffSetupCopy();
    addresses = [];
    keyWindow = { close: vi.fn() };
    window.open = vi.fn((address) => { addresses.push(address); return keyWindow; });
  });

  const finishInWindow = () => fistful.finishInWindow(addresses.at(-1));
  const isSaved = () => fistful.parts.size === 2;
  const wait = (check) => vi.waitFor(() => { if (!check()) throw new Error('not yet'); }, { timeout: 5000 });
  /** Until the made-up window has handed over the key */
  async function turnOnInSettings() {
    document.body.appendChild(createSetupCopySetting());
    press('setup-copy-turn-on');
    finishInWindow();
    await wait(() => byId('setup-copy-turn-off'));
  }

  describe('before a sync', () => {
    it('asks once, waits, and starts the sync after the setup is saved', async () => {
      const sync = offerSetupCopyBeforeSync();
      await wait(() => byId('setup-copy-offer-continue'));
      press('setup-copy-offer-continue');
      expect(addresses[0]).toMatch(/^https:\/\/fistful\.app\/connect#[0-9a-f]{64}$/);
      expect(byId('fistful-status').textContent).toContain('Your sync starts after that');
      finishInWindow();
      await sync;
      expect(isSaved()).toBe(true);
      expect(keyWindow.close).toHaveBeenCalled();
      expect(byId('setup-copy-offer-overlay')).toBeNull();
    });

    it.each([
      ['nobody is signed in', () => { browser[STORAGE.FISTFUL_ENABLED] = false; }],
      ['Fistful does not keep setups for this person', () => { delete fistful.state.connection.setup; }],
      ['Fistful is out of reach', () => { fistful.state.isDown = true; }],
      ['the user has answered before', () => { browser[STORAGE.FISTFUL_SETUP_OFFER_DONE] = true; }],
    ])('does not ask when %s', async (_when, arrange) => {
      arrange();
      await offerSetupCopyBeforeSync();
      expect(byId('setup-copy-offer-overlay')).toBeNull();
    });

    it('goes on with the sync after Not now, and does not ask again', async () => {
      const sync = offerSetupCopyBeforeSync();
      await wait(() => byId('setup-copy-offer-skip'));
      press('setup-copy-offer-skip');
      await sync;
      await offerSetupCopyBeforeSync();
      expect(byId('setup-copy-offer-overlay')).toBeNull();
      expect(fistful.parts.size).toBe(0);
    });

    it('says so when the setup could not be saved, and lets the user go on', async () => {
      const sync = offerSetupCopyBeforeSync();
      await wait(() => byId('setup-copy-offer-continue'));
      press('setup-copy-offer-continue');
      finishInWindow();
      fistful.state.before = (what) => { if (what === 'GET setup') throw new Error('broken'); };
      await wait(() => byId('fistful-status')?.textContent.includes('could not be saved'));
      press('setup-copy-offer-skip');
      await sync;
    });

    it('stays open when the browser blocks the window', async () => {
      const sync = offerSetupCopyBeforeSync();
      await wait(() => byId('setup-copy-offer-continue'));
      window.open.mockReturnValue(null);
      press('setup-copy-offer-continue');
      await wait(() => byId('setup-copy-offer-continue'));
      expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('Popup blocked'), 'error', 5000);
      press('setup-copy-offer-skip');
      await sync;
    });
  });

  describe('in the settings', () => {
    it('is turned on and off there', async () => {
      await turnOnInSettings();
      expect(isSaved()).toBe(true);
      expect(byId('setup-copy-status').textContent).toMatch(/Fistful keeps your setup.*Last saved/);
      press('setup-copy-turn-off');
      expect(byId('setup-copy-turn-on')).not.toBeNull();
      expect(browser[STORAGE.FISTFUL_SETUP_COPY]).toBeUndefined();
      expect(isSaved()).toBe(true);
    });

    it('can be cancelled', async () => {
      document.body.appendChild(createSetupCopySetting());
      press('setup-copy-turn-on');
      // Nothing comes, whatever Fistful answers meanwhile
      fistful.state.isDown = true;
      await new Promise((resolve) => { setTimeout(resolve, 1100); });
      press('setup-copy-cancel');
      await wait(() => byId('setup-copy-turn-on'));
      expect(fistful.parts.size).toBe(0);
    });
  });

  describe('once it is on', () => {
    beforeEach(turnOnInSettings);

    it('saves a changed setting a moment later, without another window', async () => {
      watchSetup();
      setSetting('questrade', 'lookbackDays', 9);
      await wait(() => fistful.parts.get('settings-questrade').open.includes('9'));
      expect(window.open).toHaveBeenCalledTimes(1);
      const count = fistful.requests.length;
      setupStorage.set('questrade_config', browser.questrade_config);
      await new Promise((resolve) => { setTimeout(resolve, 2200); });
      expect(fistful.requests).toHaveLength(count);
    });

    it('needs no window for the next sync on this page', async () => {
      openSetupForSync();
      expect(window.open).toHaveBeenCalledTimes(1);
      browser.questrade_accounts_list = '[{"questradeAccount":{"id":"1"},"syncEnabled":true,"lastSyncDate":"2026-01-02"}]';
      const before = fistful.state.revision;
      await saveSetupAfterSync();
      expect(fistful.state.revision).toBe(before + 1);
    });

    it.each([
      ['before', () => fistful.changeKey()],
      ['in the middle of the save', () => {
        fistful.state.before = (what) => { if (what === 'PUT setup') { fistful.state.before = null; fistful.changeKey(); } };
      }],
    ])('asks for the new key at the next sync when the user made one %s', async (_when, makeKey) => {
      makeKey();
      browser.questrade_config = '{"settings":{"lookbackDays":4}}';
      await saveSetupAfterSync();
      openSetupForSync();
      expect(window.open).toHaveBeenCalledTimes(2);
      finishInWindow();
      expect(await openSetupBeforeSync()).toBe(true);
      expect(fistful.parts.get('settings-questrade').open).toContain('4');
    });

    it('sends nothing to somebody else who signs in here, and asks them first', async () => {
      fistful.state.connection = { ...CONNECTION, person: { id: 'robin', name: 'Robin Birch' } };
      browser.questrade_config = '{"settings":{"lookbackDays":4}}';
      const before = fistful.state.revision;
      await saveSetupAfterSync();
      expect(fistful.state.revision).toBe(before);
      expect(browser[STORAGE.FISTFUL_SETUP_COPY]).toBeUndefined();
      const sync = offerSetupCopyBeforeSync();
      await wait(() => byId('setup-copy-offer-skip'));
      press('setup-copy-offer-skip');
      await sync;
    });

    describe('a sync', () => {
      const lockAgain = () => { fistful.state.connection = null; return loadSetupForSync().then(() => { fistful.state.connection = structuredClone(CONNECTION); }); };

      it('starts with the newest setup, and shares its record of uploads', async () => {
        fistful.state.revision += 1;
        fistful.parts.set('settings-questrade', {
          id: 'settings-questrade', version: fistful.state.revision, format: 1, open: '{"lookbackDays":7}',
        });
        openSetupForSync();
        expect(await openSetupBeforeSync()).toBe(true);
        expect(browser.questrade_config).toContain('7');
        expect(getSharedSetup().owner).toBe('sam');
        expect(window.open).toHaveBeenCalledTimes(1);
      });

      it('waits for the key from the window that its click opened', async () => {
        await lockAgain();
        openSetupForSync();
        const sync = openSetupBeforeSync();
        await wait(() => byId('fistful-status')?.textContent.includes('Your sync starts after that'));
        press('setup-sync-again');
        expect(window.open).toHaveBeenCalledTimes(3);
        finishInWindow();
        expect(await sync).toBe(true);
        expect(byId('setup-sync-overlay')).toBeNull();
      });

      it('does not start when the user cancels it', async () => {
        await lockAgain();
        const sync = openSetupBeforeSync();
        await wait(() => byId('setup-sync-unlock'));
        window.open.mockReturnValueOnce(null);
        press('setup-sync-unlock');
        await wait(() => toast.show.mock.calls.some(([text]) => text.includes('Popup blocked')));
        press('setup-sync-skip');
        expect(await sync).toBe(false);
      });

      it('does not start while Fistful is out of reach, and can be tried again', async () => {
        fistful.state.isDown = true;
        const sync = openSetupBeforeSync();
        await wait(() => byId('fistful-status')?.textContent.includes('Nothing was synced'));
        expect(getSharedSetup()).toBeNull();
        fistful.state.isDown = false;
        press('setup-sync-retry');
        expect(await sync).toBe(true);
      });

      it('goes on alone when Fistful keeps no setups any more', async () => {
        delete fistful.state.connection.setup;
        expect(await openSetupBeforeSync()).toBe(true);
        expect(getSharedSetup()).toBeNull();
      });

      it('goes on alone when somebody else is signed in, who is asked the next time', async () => {
        fistful.state.connection.person.id = 'robin';
        expect(await openSetupBeforeSync()).toBe(true);
        expect([getSharedSetup(), browser[STORAGE.FISTFUL_SETUP_COPY]]).toEqual([null, undefined]);
      });

      it('asks to unlock when the user made a new key meanwhile', async () => {
        fistful.changeKey();
        const sync = openSetupBeforeSync();
        await wait(() => byId('setup-sync-unlock'));
        press('setup-sync-unlock');
        finishInWindow();
        expect(await sync).toBe(true);
      });
    });
  });

  it('opens no window for a sync while it is off', async () => {
    openSetupForSync();
    expect(await openSetupBeforeSync()).toBe(true);
    await saveSetupAfterSync();
    expect(window.open).not.toHaveBeenCalled();
    expect(fistful.requests).toEqual([]);
  });
});
