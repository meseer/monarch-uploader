import { webcrypto } from 'node:crypto';
import { getFilteredAccounts } from '../../src/api/monarchAccounts';
import { STORAGE } from '../../src/core/config';
import { clearRegistry, registerIntegration } from '../../src/core/integrationRegistry';
import { setupStorage } from '../../src/core/storageAdapter';
import questrade from '../../src/integrations/questrade/manifest';
import rogersbank from '../../src/integrations/rogersbank/manifest';
import { startAccountTurn } from '../../src/services/setup/accountTurn';
import { formatDaysAgoLocal } from '../../src/core/utils';
import { setSetting } from '../../src/services/common/configStore';
import { acquireSyncLock } from '../../src/services/common/syncLock';
import { removeSetupOnceSaved } from '../../src/services/setup/setupHome';
import { getSharedSetup, loadSetupForSync, turnOffSetupCopy, watchSetup } from '../../src/services/setup/setupSession';
import {
  createSetupCopySetting,
  offerSetupCopyBeforeSync,
  openSetupBeforeSync,
  openSetupForSync,
  saveSetupAfterSync,
} from '../../src/ui/components/setupCopy';
import { isMonarchConnected, signInToMonarch } from '../../src/ui/components/monarchLoginLink';
import toast from '../../src/ui/toast';
import { createFakeFistful } from '../helpers/fakeFistful';
import { UPLOAD_KEYS } from '../helpers/uploadKeys';

vi.mock('../../src/api/monarchAccounts', async (load) => ({ ...(await load()), getFilteredAccounts: vi.fn() }));
vi.mock('../../src/ui/toast', () => ({ default: { show: vi.fn() } }));
vi.mock('../../src/ui/components/monarchLoginLink', () => ({
  isMonarchConnected: vi.fn(() => true),
  signInToMonarch: vi.fn(),
}));

const byId = (id) => document.getElementById(id);
const press = (id) => byId(id).click();
const CONNECTION = {
  person: { id: 'sam', name: 'Sam Maple' },
  browser: { id: 'browser', label: 'Firefox', expiresAt: '2099-01-01T00:00:00.000Z' },
  setup: true,
};

describe('setup copy', () => {
  let fistful;
  let browser;
  let addresses;
  let keyWindow;

  beforeAll(() => vi.stubGlobal('crypto', webcrypto));
  afterAll(() => vi.unstubAllGlobals());

  beforeEach(() => {
    toast.show.mockClear();
    getFilteredAccounts.mockReset().mockResolvedValue([{ id: 'm1' }, { id: 'm2' }]);
    document.body.innerHTML = '';
    clearRegistry();
    [questrade, rogersbank].forEach((manifest) =>
      registerIntegration({ manifest, api: {}, auth: {}, injectionPoint: {} }),
    );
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
    window.open = vi.fn((address) => {
      addresses.push(address);
      return keyWindow;
    });
  });

  const finishInWindow = () => fistful.finishInWindow(addresses.at(-1));
  const isSaved = () => fistful.parts.size === 2;
  const wait = (check) =>
    vi.waitFor(
      () => {
        if (!check()) throw new Error('not yet');
      },
      { timeout: 5000 },
    );
  /** The browser stores the setup still, because a sync was running. setupHome.test.js has the rest. */
  async function turnOnInSettings() {
    const syncLock = acquireSyncLock('questrade', 'x');
    document.body.appendChild(createSetupCopySetting());
    press('setup-copy-turn-on');
    finishInWindow();
    await wait(() => byId('setup-copy-turn-off'));
    await removeSetupOnceSaved();
    syncLock.release();
  }

  describe('the record of uploads', () => {
    const uploads = (...ids) => ids.map((id) => ({ id, date: formatDaysAgoLocal(0), merchant: null }));
    const rogers = (...ids) =>
      JSON.stringify([{ rogersbankAccount: { id: '9' }, syncEnabled: true, uploadedTransactions: uploads(...ids) }]);
    const idsOf = (stored) => JSON.parse(stored.rogersbank_accounts_list)[0].uploadedTransactions.map(({ id }) => id);
    const whatWasSaved = () => fistful.requests.map(({ what }) => what).filter((what) => what.startsWith('PUT'));

    /** A browser with nothing in it gets the setup, and is about to sync Rogers */
    async function getInAnotherBrowser() {
      turnOffSetupCopy();
      const other = { [STORAGE.FISTFUL_ENABLED]: true };
      fistful.use(other);
      document.body.innerHTML = '';
      await turnOnInSettings();
      await loadSetupForSync();
      const turn = await startAccountTurn('rogersbank', '9');
      await turn.finish();
      return other;
    }

    /** Another browser syncs this account of Rogers */
    async function getBusyAccount(id) {
      const turn = { turn: 'other', endsAt: 99 };
      fistful.turns.set(await getSharedSetup().lock.nameFor(`rogersbank/${id}`), turn);
      return turn;
    }

    beforeEach(() => {
      browser.rogersbank_accounts_list = rogers('a', 'b');
    });

    it('of every account is on Fistful before the accounts are, whichever bank syncs', async () => {
      await turnOnInSettings();
      expect(whatWasSaved().indexOf('PUT setup')).toBeGreaterThan(whatWasSaved().lastIndexOf('PUT accounts/batches'));
      expect(idsOf(await getInAnotherBrowser())).toEqual(['a', 'b']);
    });

    it('is completed with the next sync of any bank when it was left out before', async () => {
      delete browser.rogersbank_accounts_list;
      await turnOnInSettings();
      browser.rogersbank_accounts_list = rogers('a');
      fistful.requests.length = 0;
      await loadSetupForSync();
      expect(whatWasSaved()).toContain('PUT accounts/batches');
      fistful.requests.length = 0;
      await loadSetupForSync();
      expect(whatWasSaved()).toEqual([]);
      expect(idsOf(await getInAnotherBrowser())).toEqual(['a']);
    });

    it('is told again after the user made a new key', async () => {
      await turnOnInSettings();
      fistful.changeKey();
      await loadSetupForSync();
      fistful.requests.length = 0;
      openSetupForSync();
      const sync = openSetupBeforeSync();
      fistful.finishInWindow(addresses.at(-1), { setupKey: '22'.repeat(32) });
      expect(await sync).toBe(true);
      expect(whatWasSaved()).toContain('PUT accounts/batches');
    });

    it.each([
      [{ nickname: 'World Elite' }, 'World Elite'],
      [{ displayName: 'Rogers Mastercard' }, 'Rogers Mastercard'],
      [{ name: 'Card' }, 'Card'],
      [{}, '9'],
    ])('that can not be saved keeps settings sync off, and names the account %j', async (names, shown) => {
      const [stored] = JSON.parse(browser.rogersbank_accounts_list);
      Object.assign(stored.rogersbankAccount, names);
      browser.rogersbank_accounts_list = JSON.stringify([stored]);
      fistful.state.before = (what) => {
        fistful.state.isDown ||= what === 'PUT accounts/turns';
      };
      document.body.appendChild(createSetupCopySetting());
      press('setup-copy-turn-on');
      finishInWindow();
      await wait(() => byId('setup-copy-turn-on'));
      expect(byId('fistful-status').textContent).toContain(`Rogers Bank, ${shown}: Can't reach Fistful`);
      expect(fistful.parts.size).toBe(0);
      expect(browser[STORAGE.FISTFUL_SETUP_COPY]).toBeUndefined();
    });

    it('of one account that another browser syncs holds up no other account', async () => {
      const ids = Array.from({ length: 13 }, (_, i) => String(i));
      delete browser.rogersbank_accounts_list;
      await turnOnInSettings();
      await loadSetupForSync();
      browser.rogersbank_accounts_list = JSON.stringify(
        ids.map((id) => ({ rogersbankAccount: { id }, syncEnabled: true, uploadedTransactions: uploads(`t${id}`) })),
      );
      const busy = await getBusyAccount('3');
      expect(await loadSetupForSync()).toBe('ready');
      const isHeld = [...fistful.turns.values()].filter(({ endsAt }) => endsAt > 0);
      expect(isHeld).toEqual([busy]);
      expect(fistful.batches.size).toBe(12);
      fistful.turns.clear();
      await loadSetupForSync();
      expect(fistful.batches.size).toBe(13);
    });
  });

  describe('before a sync', () => {
    it('asks once, waits, and starts the sync after the setup is saved', async () => {
      const sync = offerSetupCopyBeforeSync();
      await wait(() => byId('setup-copy-offer-continue'));
      press('setup-copy-offer-continue');
      expect(addresses[0]).toMatch(/^https:\/\/fistful\.app\/connect#[0-9a-f]{64}$/);
      expect(byId('fistful-status').textContent).toContain('Continue in the new window');
      finishInWindow();
      await sync;
      expect(isSaved()).toBe(true);
      expect(keyWindow.close).toHaveBeenCalled();
      expect(byId('setup-copy-offer-overlay')).toBeNull();
    });

    it.each([
      [
        'nobody is signed in',
        () => {
          browser[STORAGE.FISTFUL_ENABLED] = false;
        },
      ],
      [
        'Fistful does not keep setups for this person',
        () => {
          delete fistful.state.connection.setup;
        },
      ],
      [
        'Fistful is out of reach',
        () => {
          fistful.state.isDown = true;
        },
      ],
      [
        'the user has answered before',
        () => {
          browser[STORAGE.FISTFUL_SETUP_OFFER_DONE] = true;
        },
      ],
    ])('does not ask when %s', async (_when, arrange) => {
      arrange();
      await offerSetupCopyBeforeSync();
      expect(byId('setup-copy-offer-overlay')).toBeNull();
    });

    it('does not offer to save an empty setup to a user who has answered before', async () => {
      Object.keys(browser)
        .filter((key) => key.endsWith('accounts_list'))
        .forEach((key) => {
          delete browser[key];
        });
      browser[STORAGE.FISTFUL_SETUP_OFFER_DONE] = true;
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
      fistful.state.before = (what) => {
        if (what === 'GET setup') throw new Error('broken');
      };
      await wait(() => byId('fistful-status')?.textContent.includes('Sync failed'));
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
      expect(byId('setup-copy-status').textContent).toMatch(/Settings sync.*Last synced/);
      press('setup-copy-turn-off');
      await wait(() => byId('setup-copy-turn-on'));
      expect(browser[STORAGE.FISTFUL_SETUP_COPY]).toBeUndefined();
      expect(isSaved()).toBe(true);
    });

    it('can be cancelled', async () => {
      document.body.appendChild(createSetupCopySetting());
      press('setup-copy-turn-on');
      // Nothing comes, whatever Fistful answers meanwhile
      fistful.state.isDown = true;
      await new Promise((resolve) => {
        setTimeout(resolve, 1100);
      });
      press('setup-copy-cancel');
      await wait(() => byId('setup-copy-turn-on'));
      expect(fistful.parts.size).toBe(0);
    });
  });

  describe('with a setup from another browser', () => {
    const settings = (days) =>
      JSON.stringify({
        settings: { lookbackDays: days },
        categoryMappings: { Food: `Food ${days}` },
        cardholders: { a: days },
      });
    const accounts = (to, more = {}) =>
      JSON.stringify([
        {
          questradeAccount: { id: '1', nickname: 'TFSA' },
          monarchAccount: { id: to, displayName: `Account ${to}` },
          syncEnabled: true,
          ...more,
        },
      ]);
    const mine = { [STORAGE.FISTFUL_ENABLED]: true };
    const open = (stored) => {
      document.body.innerHTML = '';
      browser = { ...mine, ...stored };
      fistful.use(browser);
      turnOffSetupCopy();
    };
    const lines = () => [...byId('setup-differences-list').children].map(({ textContent }) => textContent);
    const goesTo = () => JSON.parse(browser.questrade_accounts_list)[0].monarchAccount.id;
    /** What a sync does first, until it may start */
    async function join() {
      const start = offerSetupCopyBeforeSync().then(openSetupBeforeSync);
      await wait(() => byId('setup-copy-offer-continue'));
      press('setup-copy-offer-continue');
      finishInWindow();
      return start;
    }

    beforeEach(async () => {
      open({ questrade_config: settings(3), questrade_accounts_list: accounts('m1', { lastSyncDate: '2026-12-01' }) });
      await turnOnInSettings();
    });

    it('offers to get it, and asks nothing else in an empty browser', async () => {
      open({});
      const sync = offerSetupCopyBeforeSync();
      await wait(() => byId('setup-copy-offer-title'));
      expect(byId('setup-copy-offer-continue').textContent).toBe('Sign in');
      press('setup-copy-offer-continue');
      finishInWindow();
      await sync;
      expect(goesTo()).toBe('m1');
      expect(byId('setup-differences-overlay')).toBeNull();
    });

    describe('without Monarch', () => {
      beforeEach(() => {
        open({});
        getFilteredAccounts.mockRejectedValue(new Error('Monarch session not found'));
        isMonarchConnected.mockReturnValue(false);
        signInToMonarch.mockReset().mockImplementation(async () => {
          getFilteredAccounts.mockResolvedValue([{ id: 'm1' }]);
          isMonarchConnected.mockReturnValue(true);
          return true;
        });
      });
      afterEach(() => isMonarchConnected.mockReturnValue(true));

      it('offers the sign-in before a sync, and goes on after it', async () => {
        const sync = join();
        await wait(() => byId('setup-copy-offer-monarch'));
        // Closing the window asks again
        signInToMonarch.mockResolvedValueOnce(false);
        press('setup-copy-offer-monarch');
        await wait(() => byId('setup-copy-offer-monarch')?.textContent === 'Sign in to Monarch');
        press('setup-copy-offer-monarch');
        expect(await sync).toBe(true);
        expect(goesTo()).toBe('m1');
      });

      it('only says so when Monarch is out of reach', async () => {
        isMonarchConnected.mockReturnValue(true);
        const sync = join();
        await wait(() => byId('fistful-status')?.textContent.includes("Can't reach Monarch"));
        expect(byId('setup-copy-offer-monarch')).toBeNull();
        expect(browser.questrade_accounts_list).toBeUndefined();
        press('setup-copy-offer-skip');
        await sync;
      });

      it('offers it in the settings', async () => {
        document.body.appendChild(createSetupCopySetting());
        press('setup-copy-turn-on');
        finishInWindow();
        await wait(() => byId('setup-copy-monarch'));
        press('setup-copy-monarch');
        await wait(() => byId('setup-copy-turn-off'));
        expect(signInToMonarch).toHaveBeenCalledTimes(1);
      });
    });

    it('asks nothing when only the last syncs differ', async () => {
      open({ questrade_config: settings(3), questrade_accounts_list: accounts('m1', { lastSyncDate: '2026-12-20' }) });
      await join();
      expect(byId('setup-differences-overlay')).toBeNull();
    });

    it('lists what this browser had chosen differently, and keeps the other choices', async () => {
      open({ questrade_config: settings(9), questrade_accounts_list: accounts('m2') });
      const sync = join();
      await wait(() => byId('setup-differences-keep'));
      expect(lines()).toEqual([
        'Questrade: settings',
        'Questrade: category mappings',
        'Questrade: other mappings',
        'Questrade, TFSA: Account m1 (synced), Account m2 (this browser)',
      ]);
      press('setup-differences-keep');
      await sync;
      expect([goesTo(), JSON.parse(browser.questrade_config)]).toEqual(['m1', JSON.parse(settings(3))]);
    });

    it("uses this browser's choices everywhere when the user says so", async () => {
      open({ questrade_config: settings(9), questrade_accounts_list: accounts('m2') });
      const sync = join();
      await wait(() => byId('setup-differences-use-mine'));
      press('setup-differences-use-mine');
      await sync;
      expect([goesTo(), JSON.parse(browser.questrade_config)]).toEqual(['m2', JSON.parse(settings(9))]);
      expect(fistful.parts.get('settings-questrade').open).toContain('9');
      open({});
      await join();
      expect(goesTo()).toBe('m2');
    });

    it.each([
      [
        'the save fails',
        async (sync) => {
          await wait(() => byId('fistful-status')?.textContent.includes('Sync failed'));
          fistful.state.before = null;
          press('setup-copy-offer-continue');
          finishInWindow();
          return sync;
        },
      ],
      [
        'the page is closed before the answer',
        async () => {
          await wait(() => byId('setup-differences-keep'));
          document.body.innerHTML = '';
          fistful.use(browser);
          return openSetupBeforeSync();
        },
      ],
    ])('asks again whose choices to use when %s', async (what, goOn) => {
      open({ questrade_accounts_list: accounts('m2') });
      if (what === 'the save fails')
        fistful.state.before = (call) => {
          if (call === 'PUT setup') throw new Error('lost');
        };
      // Something that only this browser has, so that there is something to save
      browser.rogersbank_config = '{"settings":{"lookbackDays":2}}';
      const started = goOn(join());
      await wait(() => byId('setup-differences-use-mine'));
      press('setup-differences-use-mine');
      expect(await started).toBe(true);
      expect(goesTo()).toBe('m2');
      expect(byId('setup-differences-overlay')).toBeNull();
      expect(await openSetupBeforeSync()).toBe(true);
    });

    it('keeps what a sync changed before the answer', async () => {
      open({ questrade_config: settings(3), questrade_accounts_list: accounts('m2') });
      join();
      await wait(() => byId('setup-differences-use-mine'));
      browser.questrade_accounts_list = accounts('m1', { lastSyncDate: '2026-12-25' });
      press('setup-differences-use-mine');
      await wait(() => goesTo() === 'm2');
      expect(JSON.parse(browser.questrade_accounts_list)[0].lastSyncDate).toBe('2026-12-25');
    });

    it('names an account whose other settings differ', async () => {
      open({ questrade_config: settings(3), questrade_accounts_list: accounts('m1', { syncEnabled: false }) });
      await turnOnInSettings();
      await wait(() => byId('setup-differences-list'));
      expect(lines()).toEqual(['Questrade, TFSA: settings']);
    });

    describe('and another Monarch household', () => {
      beforeEach(() => {
        getFilteredAccounts.mockResolvedValue([{ id: 'elsewhere' }]);
        open({ questrade_config: settings(9) });
      });

      it('takes nothing in before a sync unless the user says so', async () => {
        const sync = join();
        await wait(() => byId('setup-copy-offer-anyway'));
        expect([
          browser.questrade_config,
          browser.questrade_accounts_list,
          browser[STORAGE.FISTFUL_SETUP_COPY],
        ]).toEqual([settings(9), undefined, undefined]);
        press('setup-copy-offer-anyway');
        await wait(() => byId('setup-differences-keep'));
        press('setup-differences-keep');
        await sync;
        expect(goesTo()).toBe('m1');
      });

      it('can be left off or used from the settings', async () => {
        const start = async () => {
          press('setup-copy-turn-on');
          finishInWindow();
          await wait(() => byId('setup-copy-anyway'));
        };
        document.body.appendChild(createSetupCopySetting());
        await start();
        press('setup-copy-cancel');
        expect(byId('setup-copy-turn-on')).not.toBeNull();
        await start();
        press('setup-copy-anyway');
        await wait(() => byId('setup-copy-turn-off'));
        expect(goesTo()).toBe('m1');
      });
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
      await new Promise((resolve) => {
        setTimeout(resolve, 2200);
      });
      expect(fistful.requests).toHaveLength(count);
    });

    it('needs no window for the next sync on this page', async () => {
      openSetupForSync();
      expect(window.open).toHaveBeenCalledTimes(1);
      browser.questrade_accounts_list =
        '[{"questradeAccount":{"id":"1"},"syncEnabled":true,"lastSyncDate":"2026-01-02"}]';
      const before = fistful.state.revision;
      await saveSetupAfterSync();
      expect(fistful.state.revision).toBe(before + 1);
    });

    it.each([
      ['before', () => fistful.changeKey()],
      [
        'in the middle of the save',
        () => {
          fistful.state.before = (what) => {
            if (what === 'PUT setup') {
              fistful.state.before = null;
              fistful.changeKey();
            }
          };
        },
      ],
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
      const lockAgain = () => {
        fistful.state.connection = null;
        return loadSetupForSync().then(() => {
          fistful.state.connection = structuredClone(CONNECTION);
        });
      };

      it('starts with the newest setup, and shares its record of uploads', async () => {
        fistful.state.revision += 1;
        fistful.parts.set('settings-questrade', {
          id: 'settings-questrade',
          version: fistful.state.revision,
          format: 1,
          open: '{"lookbackDays":7}',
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
        await wait(() => byId('fistful-status')?.textContent.includes('Continue in the new window'));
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
        await wait(() => byId('fistful-status')?.textContent.includes('Nothing was uploaded'));
        expect(getSharedSetup()).toBeNull();
        fistful.state.isDown = false;
        press('setup-sync-retry');
        expect(await sync).toBe(true);
      });

      it('asks first when Monarch knows none of the accounts, and uploads nothing until then', async () => {
        browser.questrade_accounts_list =
          '[{"questradeAccount":{"id":"1"},"monarchAccount":{"id":"m9"},"syncEnabled":true}]';
        const cancelled = openSetupBeforeSync();
        await wait(() => byId('setup-sync-anyway'));
        expect(getSharedSetup()).toBeNull();
        press('setup-sync-skip');
        expect(await cancelled).toBe(false);
        const sync = openSetupBeforeSync();
        await wait(() => byId('setup-sync-anyway'));
        press('setup-sync-anyway');
        expect(await sync).toBe(true);
        expect(getSharedSetup().owner).toBe('sam');
      });

      it("leaves it to the sync to say when Monarch can't be reached", async () => {
        getFilteredAccounts.mockRejectedValue(new Error('signed out'));
        browser.questrade_accounts_list =
          '[{"questradeAccount":{"id":"1"},"monarchAccount":{"id":"m9"},"syncEnabled":true}]';
        expect(await openSetupBeforeSync()).toBe(true);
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

  describe('transactions to Fistful as well', () => {
    const stored = () => JSON.parse(browser[STORAGE.FISTFUL_UPLOADS] ?? '{}').uploads;
    const isOn = () => byId('fistful-uploads-switch').querySelector('input').checked;

    beforeEach(async () => {
      await turnOnInSettings();
      document.body.innerHTML = '';
      document.body.appendChild(createSetupCopySetting(true));
      watchSetup();
    });

    async function turnOn(uploads = UPLOAD_KEYS) {
      press('fistful-uploads-switch');
      fistful.finishInWindow(addresses.at(-1), { uploads });
      await wait(() => byId('fistful-uploads-switch'));
    }

    it('are offered only to a user who may send them', () => {
      expect(byId('fistful-uploads-text').textContent).toBe(
        'Transaction syncWith categories, tags and notes, in addition to Monarch. Encrypted on your device.',
      );
      document.body.innerHTML = '';
      document.body.appendChild(createSetupCopySetting());
      expect(byId('fistful-uploads-switch')).toBeNull();
    });

    it('start with the keys from the window, which is told what it is for', async () => {
      await turnOn();
      expect(new URL(addresses.at(-1)).searchParams.get('for')).toBe('uploads');
      expect(stored()).toEqual(UPLOAD_KEYS);
      expect(fistful.state.mayUpload).toBe(UPLOAD_KEYS.household);
      expect(isOn()).toBe(true);
      expect(byId('fistful-uploads-setting').textContent).not.toContain("Couldn't");
    });

    it("reach the user's other browsers, locked", async () => {
      await turnOn();
      await saveSetupAfterSync();
      expect(JSON.stringify([...fistful.parts.values()])).not.toContain(UPLOAD_KEYS.tagSecret);

      document.body.innerHTML = '';
      browser = { [STORAGE.FISTFUL_ENABLED]: true };
      fistful.use(browser);
      turnOffSetupCopy();
      const start = offerSetupCopyBeforeSync().then(openSetupBeforeSync);
      await wait(() => byId('setup-copy-offer-continue'));
      press('setup-copy-offer-continue');
      finishInWindow();
      expect(await start).toBe(true);
      expect(stored()).toEqual(UPLOAD_KEYS);
    });

    it('end here and in the other browsers', async () => {
      await turnOn();
      press('fistful-uploads-switch');
      expect(isOn()).toBe(false);
      expect(stored()).toBeUndefined();
      await wait(() => fistful.state.mayUpload === false);
    });

    it('end when settings sync is turned off', async () => {
      await turnOn();
      turnOffSetupCopy();
      expect(stored()).toBeUndefined();
      await wait(() => fistful.state.mayUpload === false);
    });

    it.each([
      ['the window leaves no keys', () => {}, null],
      ['Fistful refuses', () => (fistful.state.isDown = true), UPLOAD_KEYS],
      [
        'somebody else is signed in',
        () => (fistful.state.connection = { ...CONNECTION, person: { id: 'robin', name: 'Robin Birch' } }),
        UPLOAD_KEYS,
      ],
    ])('stay off when %s, and say so', async (_when, change, uploads) => {
      press('fistful-uploads-switch');
      fistful.finishInWindow(addresses.at(-1), { uploads });
      const leave = fistful.state.before;
      fistful.state.before = (what) => what.startsWith('GET handovers') && queueMicrotask(change);
      await wait(() => byId('fistful-uploads-switch'));
      fistful.state.before = leave;
      expect(byId('fistful-uploads-setting').textContent).toContain("Couldn't turn it on. Try again.");
      expect(stored()).toBeUndefined();
    });

    it('can be cancelled, and say when the browser blocks the window', async () => {
      press('fistful-uploads-switch');
      press('fistful-uploads-cancel');
      await wait(() => byId('fistful-uploads-switch'));
      expect(byId('fistful-uploads-setting').textContent).not.toContain("Couldn't");
      window.open.mockReturnValueOnce(null);
      press('fistful-uploads-switch');
      await wait(() => toast.show.mock.calls.length > 0);
      expect(byId('fistful-uploads-switch')).not.toBeNull();
      expect(stored()).toBeUndefined();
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
