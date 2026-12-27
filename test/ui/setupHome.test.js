import { webcrypto } from 'node:crypto';
import { STORAGE } from '../../src/core/config';
import { createFakeFistful } from '../helpers/fakeFistful';

vi.mock('../../src/api/monarchAccounts', () => ({
  getFilteredAccounts: vi.fn(async () => [{ id: 'm1' }, { id: 'm2' }]),
}));
vi.mock('../../src/ui/toast', () => ({ default: { show: vi.fn() } }));

const byId = (id) => document.getElementById(id);
const press = (id) => byId(id).click();
const status = () =>
  (document.querySelector('[role=dialog]') ?? document).querySelector('#fistful-status')?.textContent ?? '';
const wait = (check) =>
  vi.waitFor(
    () => {
      if (!check()) throw new Error('not yet');
    },
    { timeout: 5000 },
  );
const CONNECTION = {
  person: { id: 'sam', name: 'Sam Maple' },
  browser: { id: 'browser', label: 'Firefox', expiresAt: '2099-01-01T00:00:00.000Z' },
  setup: true,
  recoveryCode: true,
};
const DAY = 24 * 60 * 60 * 1000;
const CONFIG = '{"settings":{"lookbackDays":3},"categoryMappings":{"Groceries":"Food"}}';
const account = (id, more = {}) => ({
  questradeAccount: { id, nickname: `Account ${id}` },
  monarchAccount: { id: `m${id}` },
  syncEnabled: true,
  ...more,
});
const upload = (id) => ({ id, date: '2026-12-20', merchant: 'Shop' });

describe('a browser that stores none of the setup', () => {
  let fistful;
  let laptop;
  let desktop;
  let addresses;

  beforeAll(() => vi.stubGlobal('crypto', webcrypto));
  afterAll(() => vi.unstubAllGlobals());
  afterEach(() => vi.useRealTimers());

  beforeEach(() => {
    fistful = createFakeFistful();
    fistful.state.connection = structuredClone(CONNECTION);
    laptop = {
      [STORAGE.FISTFUL_ENABLED]: true,
      questrade_config: CONFIG,
      questrade_accounts_list: JSON.stringify([account('1', { uploadedTransactions: [upload('t1')] }), account('2')]),
    };
    desktop = { [STORAGE.FISTFUL_ENABLED]: true };
    addresses = [];
    window.open = vi.fn((address) => {
      addresses.push(address);
      return { close: vi.fn() };
    });
  });

  /** A page that has just been opened: nothing is left in the memory of an earlier one */
  async function openPage(browser) {
    fistful.use(browser);
    document.body.innerHTML = '';
    vi.resetModules();
    const page = {
      ...(await import('../../src/core/integrationRegistry')),
      ...(await import('../../src/services/setup/setupStart')),
      ...(await import('../../src/services/setup/setupCopy')),
      ...(await import('../../src/services/setup/setupSession')),
      ...(await import('../../src/services/setup/setupHome')),
      ...(await import('../../src/services/setup/accountTurn')),
      ...(await import('../../src/services/common/configStore')),
      ...(await import('../../src/services/common/syncLock')),
      ...(await import('../../src/ui/components/setupCopy')),
      ...(await import('../../src/ui/components/setupHome')),
      ...(await import('../../src/ui/components/fistfulAccount')),
      accounts: (await import('../../src/services/common/accountService')).default,
      toast: (await import('../../src/ui/toast')).default,
    };
    const { default: questrade } = await import('../../src/integrations/questrade/manifest');
    const { default: rogersbank } = await import('../../src/integrations/rogersbank/manifest');
    [questrade, rogersbank].forEach((manifest) =>
      page.registerIntegration({ manifest, api: {}, auth: {}, injectionPoint: {} }),
    );
    page.startSetup();
    return page;
  }

  const finishInWindow = () => fistful.finishInWindow(addresses.at(-1));
  /** Something that Fistful has not heard of yet */
  const uploadUntold = (browser, id) => {
    const accounts = JSON.parse(browser.questrade_accounts_list);
    accounts[0].uploadedTransactions.unshift(upload(id));
    browser.questrade_accounts_list = JSON.stringify(accounts);
  };
  const stored = (browser) =>
    Object.keys(browser).filter((key) => /questrade|rogersbank|setup_copy/.test(key) && !key.includes('sync_lock'));

  async function turnOn(page) {
    document.body.appendChild(page.createSetupCopySetting());
    press('setup-copy-turn-on');
    finishInWindow();
    await wait(() => byId('setup-home-remove'));
  }

  async function remove() {
    press('setup-home-remove');
    await wait(() => byId('setup-home-store') || (status().match(/./) && !status().includes('Checking')));
  }

  /** The laptop, after the setup was removed from it, with a page that has just been opened */
  async function openWithoutSetup() {
    const page = await openPage(laptop);
    await turnOn(page);
    await remove();
    return openPage(laptop);
  }

  async function sync(page, ids = ['1']) {
    page.openSetupForSync();
    if (page.needsSetupKey()) finishInWindow();
    if (!(await page.openSetupBeforeSync())) return false;
    for (const id of ids) await (await page.startAccountTurn('questrade', id)).finish();
    await page.saveSetupAfterSync();
    return true;
  }

  describe('removing it', () => {
    let page;
    beforeEach(async () => {
      page = await openPage(laptop);
      await turnOn(page);
    });

    it('leaves nothing here, and this page goes on with it', async () => {
      await remove();
      expect(stored(laptop)).toEqual([]);
      expect(JSON.stringify(laptop)).not.toMatch(/Account 1|Groceries|t1/);
      expect(page.getSetting('questrade', 'lookbackDays')).toBe(3);
      expect(page.accounts.getAccounts('questrade')).toHaveLength(2);
      expect(byId('setup-home-store').querySelector('input').checked).toBe(false);
    });

    it('first tells Fistful what only this browser knew of uploads', async () => {
      expect(fistful.batches.size).toBe(1);
      uploadUntold(laptop, 't2');
      await remove();
      expect(fistful.batches.size).toBe(2);
      const other = await openPage(desktop);
      await turnOn(other);
      await sync(other);
      const { uploadedTransactions } = other.accounts.getAccountData('questrade', '1');
      expect(uploadedTransactions.map(({ id }) => id).sort()).toEqual(['t1', 't2']);
    });

    // After a new key Fistful has no record, whatever this browser told it before
    it.each([[[]], [['2']], [['1', '2']]])(
      'tells Fistful all of it again after a new key, with %j synced since',
      async (ids) => {
        await sync(page, ['1', '2']);
        fistful.changeKey();
        page = await openPage(laptop);
        if (ids.length > 0) await sync(page, ids);
        document.body.appendChild(page.createSetupCopySetting());
        press('setup-home-remove');
        if (page.needsSetupKey()) finishInWindow();
        await wait(() => byId('setup-home-store'));
        expect(fistful.batches.size).toBe(1);
        page = await openPage(laptop);
        await sync(page);
        expect(page.accounts.getAccountData('questrade', '1').uploadedTransactions).toMatchObject([{ id: 't1' }]);
      },
    );

    it("does not happen when the browser can't store where the setup is", async () => {
      const setValue = globalThis.GM_setValue;
      globalThis.GM_setValue = (key, value) => {
        if (key !== STORAGE.FISTFUL_SETUP_ONLY) setValue(key, value);
      };
      expect(await page.removeSetupHere()).toContain("Couldn't remove the local copy");
      expect(stored(laptop)).toHaveLength(4);
      expect(page.isSetupCopyOn()).toBe(true);
      expect(page.accounts.getAccounts('questrade')).toHaveLength(2);
    });

    it.each([
      [
        'there is no recovery code',
        () => {
          fistful.state.connection.recoveryCode = false;
        },
        'Create a recovery code',
      ],
      ['a sync is running', () => page.acquireSyncLock('questrade', '1'), 'An upload is running'],
      [
        'Fistful is out of reach',
        () => {
          fistful.state.isDown = true;
        },
        "Can't reach Fistful",
      ],
      [
        'Fistful keeps no setup any more',
        () => {
          fistful.state.connection.setup = false;
        },
        'Unlock your settings',
      ],
      [
        'another browser is syncing an account',
        async () => {
          const other = await openPage(desktop);
          await turnOn(other);
          await other.loadSetupForSync();
          await other.startAccountTurn('questrade', '1');
          fistful.use(laptop);
          uploadUntold(laptop, 't2');
        },
        'Another browser',
      ],
      [
        'a part was saved by a newer version',
        () => {
          fistful.parts.set('settings-questrade', {
            id: 'settings-questrade',
            version: (fistful.state.revision += 1),
            format: 2,
            open: '{}',
          });
        },
        'Update Monarch Uploader',
      ],
      [
        'Fistful gives something else back',
        () => {
          uploadUntold(laptop, 't2');
          fistful.state.before = (what) => {
            if (what === 'PUT accounts/turns')
              fistful.parts.set('settings-questrade', {
                ...fistful.parts.get('settings-questrade'),
                open: '{"lookbackDays":7}',
              });
          };
        },
        'Settings just changed',
      ],
    ])('does not happen when %s', async (_when, change, problem) => {
      await change();
      expect(await page.removeSetupHere()).toContain(problem);
      expect(stored(laptop)).toContain('questrade_accounts_list');
      expect(laptop[STORAGE.FISTFUL_SETUP_ONLY]).toBeUndefined();
      fistful.state.before = null;
    });

    it('says in the settings what stands in the way', async () => {
      fistful.state.connection.recoveryCode = false;
      await remove();
      expect(status()).toContain('Create a recovery code');
      expect(byId('setup-home-remove')).not.toBeNull();
    });

    it('asks for the key when the page has none, and can be cancelled', async () => {
      page = await openPage(laptop);
      document.body.appendChild(page.createSetupHomeLine());
      press('setup-home-remove');
      expect(status()).toContain('Continue in the new window');
      press('setup-home-cancel');
      await wait(() => byId('setup-home-remove'));
      press('setup-home-remove');
      finishInWindow();
      await wait(() => byId('setup-home-store'));
      expect(stored(laptop)).toEqual([]);
    });

    it('is finished at the next visit when the page was closed in the middle', async () => {
      await remove();
      laptop.questrade_config = CONFIG;
      laptop[STORAGE.FISTFUL_SETUP_COPY] = { personId: 'sam' };
      await openPage(laptop);
      expect(stored(laptop)).toEqual([]);
    });

    it('stops a sync in another tab before it uploads anything', async () => {
      await sync(page);
      laptop[STORAGE.FISTFUL_SETUP_ONLY] = { owner: 'sam', generation: 0 };
      await expect(page.startAccountTurn('questrade', '1')).rejects.toThrow('removed in another tab');
    });

    it('can be taken back', async () => {
      const before = [page.getSetting('questrade', 'lookbackDays'), page.accounts.getAccounts('questrade').length];
      await remove();
      press('setup-home-store');
      expect(stored(laptop)).toHaveLength(4);
      expect(laptop[STORAGE.FISTFUL_SETUP_ONLY]).toBeUndefined();
      page = await openPage(laptop);
      expect([page.getSetting('questrade', 'lookbackDays'), page.accounts.getAccounts('questrade').length]).toEqual(
        before,
      );
    });
  });

  describe('on a page that was just opened', () => {
    let page;
    beforeEach(async () => {
      page = await openWithoutSetup();
    });

    it('gets it for a sync, with the record of uploads, and saves the changes', async () => {
      expect(page.isSetupMissing()).toBe(true);
      expect(await sync(page)).toBe(true);
      expect(page.accounts.getAccountData('questrade', '1')).toMatchObject({
        monarchAccount: { id: 'm1' },
        uploadedTransactions: [{ id: 't1' }],
      });
      page.accounts.updateAccountInList('questrade', '1', { lastSyncDate: '2026-12-26' });
      await page.saveSetupAfterSync();
      expect(stored(laptop)).toEqual([]);
      page = await openPage(laptop);
      await sync(page);
      expect(page.accounts.getAccountData('questrade', '1').lastSyncDate).toBe('2026-12-26');
    });

    it('offers to get it back when the storage lost that it is on Fistful', async () => {
      delete laptop[STORAGE.FISTFUL_SETUP_ONLY];
      laptop[STORAGE.FISTFUL_SETUP_OFFER_DONE] = true;
      page = await openPage(laptop);
      expect(page.accounts.getAccounts('questrade')).toEqual([]);
      const isAsked = page.offerSetupCopyBeforeSync();
      await wait(() => byId('setup-copy-offer-continue'));
      expect(document.querySelector('[role=dialog]').textContent).toContain('Restore your settings');
      press('setup-copy-offer-continue');
      finishInWindow();
      await isAsked;
      await sync(page);
      expect(page.accounts.getAccountData('questrade', '1')).toMatchObject({
        monarchAccount: { id: 'm1' },
        uploadedTransactions: [{ id: 't1' }],
      });
    });

    it('sends nothing before it is there', async () => {
      const before = fistful.requests.length;
      page.setSetting('questrade', 'lookbackDays', 30);
      expect(await page.saveSetup()).toBe(false);
      expect(fistful.requests).toHaveLength(before);
    });

    it('starts no sync for somebody else, and keeps knowing whose it is', async () => {
      fistful.state.connection.person = { id: 'robin', name: 'Robin Birch' };
      const isSynced = sync(page);
      await wait(() => status().includes('Another person is signed in'));
      press('setup-sync-skip');
      expect(await isSynced).toBe(false);
      expect(laptop[STORAGE.FISTFUL_SETUP_ONLY].owner).toBe('sam');
    });

    it('starts no sync when Fistful keeps no setups any more', async () => {
      delete fistful.state.connection.setup;
      const isSynced = sync(page);
      await wait(() => status().includes('Nothing was uploaded'));
      press('setup-sync-skip');
      expect(await isSynced).toBe(false);
    });

    it('asks once before a sync when the user made a new key', async () => {
      const other = await openPage(desktop);
      await turnOn(other);
      fistful.changeKey();
      const isSyncedThere = sync(other, []);
      await wait(() => byId('setup-sync-unlock'));
      press('setup-sync-unlock');
      finishInWindow();
      expect(await isSyncedThere).toBe(true);
      page = await openPage(laptop);
      let isSynced = sync(page);
      await wait(() => status().includes('history was reset'));
      press('setup-sync-anyway');
      expect(await isSynced).toBe(true);
      page = await openPage(laptop);
      isSynced = await sync(page);
      expect(isSynced).toBe(true);
    });

    describe('the settings', () => {
      it('open once it is there', async () => {
        const mayOpen = page.openSetupForSettings();
        expect(status()).toContain('Continue in the new window');
        finishInWindow();
        expect(await mayOpen).toBe(true);
        expect(page.getSetting('questrade', 'lookbackDays')).toBe(3);
        expect(await page.openSetupForSettings()).toBe(true);
        expect(addresses).toHaveLength(2);
      });

      it('stay closed when the user cancels', async () => {
        const mayOpen = page.openSetupForSettings();
        press('setup-settings-skip');
        expect(await mayOpen).toBe(false);
      });

      it('open with an empty setup only after a warning', async () => {
        window.open = vi.fn(() => null);
        const mayOpen = page.openSetupForSettings();
        await wait(() => byId('setup-settings-leave'));
        press('setup-settings-leave');
        expect(status()).toContain('may upload again');
        press('setup-settings-back');
        press('setup-settings-leave');
        press('setup-settings-empty');
        expect(await mayOpen).toBe(true);
        expect(page.isSetupCopyOn()).toBe(false);
        expect(fistful.parts.size).toBeGreaterThan(0);
      });
    });
  });

  describe('a change that is not saved yet', () => {
    const closePage = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    let page;
    beforeEach(async () => {
      page = await openWithoutSetup();
      await sync(page);
    });

    it('holds the page back, is tried again, and is told once', async () => {
      expect(closePage()).toBe(false);
      vi.useFakeTimers({ shouldAdvanceTime: true });
      fistful.state.isDown = true;
      page.setSetting('questrade', 'lookbackDays', 9);
      expect(closePage()).toBe(true);
      await vi.advanceTimersByTimeAsync(65000);
      expect(page.toast.show.mock.calls.filter(([text]) => text.includes("isn't synced yet"))).toHaveLength(1);
      fistful.state.isDown = false;
      await vi.advanceTimersByTimeAsync(31000);
      await wait(() => fistful.parts.get('settings-questrade').open.includes('9'));
      await wait(() => !closePage());
    });

    it('counts uploads that the user wants again', async () => {
      const { forgetUploads } = await import('../../src/services/setup/accountRecord');
      forgetUploads('questrade', '1');
      expect(closePage()).toBe(true);
      await sync(page);
      expect(closePage()).toBe(false);
    });
  });

  describe('the offer', () => {
    /** Five syncs, and the first of them was long enough ago */
    async function prove(page, { syncs = 5, days = 15 } = {}) {
      for (let i = 0; i < syncs; i += 1) {
        await sync(page);
        await wait(() => laptop[STORAGE.FISTFUL_SETUP_PROOF]?.syncs === i + 1);
      }
      laptop[STORAGE.FISTFUL_SETUP_PROOF].since = new Date(Date.now() - days * DAY).toISOString();
    }
    let page;
    beforeEach(async () => {
      page = await openPage(laptop);
      await turnOn(page);
    });

    it('comes once it is proven, removes it, and the sync goes on', async () => {
      await prove(page);
      const isSynced = sync(page);
      await wait(() => byId('setup-removal-remove'));
      press('setup-removal-remove');
      expect(await isSynced).toBe(true);
      expect(stored(laptop)).toEqual([]);
      expect(laptop[STORAGE.FISTFUL_SETUP_PROOF]).toBeUndefined();
    });

    it('is not made again after Not now', async () => {
      await prove(page);
      const isSynced = sync(page);
      await wait(() => byId('setup-removal-skip'));
      press('setup-removal-skip');
      await isSynced;
      expect(await sync(page)).toBe(true);
      expect(stored(laptop)).toHaveLength(4);
    });

    it('says what stands in the way, and lets the sync go on', async () => {
      await prove(page);
      const isSynced = sync(page);
      await wait(() => byId('setup-removal-remove'));
      page.acquireSyncLock('questrade', '2');
      press('setup-removal-remove');
      await wait(() => status().includes('An upload is running'));
      press('setup-removal-skip');
      expect(await isSynced).toBe(true);
    });

    it.each([
      ['after four syncs', { syncs: 4 }, () => {}],
      ['within two weeks', { days: 13 }, () => {}],
      [
        'without a recovery code',
        {},
        () => {
          fistful.state.connection.recoveryCode = false;
        },
      ],
    ])('is not made %s', async (_when, proof, change) => {
      await prove(page, proof);
      change();
      expect(await sync(page)).toBe(true);
    });

    it('counts from the start when Fistful had something else', async () => {
      await prove(page);
      fistful.state.before = (what) => {
        if (what === 'GET setup') fistful.parts.get('settings-questrade').open = '{"lookbackDays":7}';
      };
      await page.countProof();
      expect(laptop[STORAGE.FISTFUL_SETUP_PROOF].syncs).toBe(0);
    });
  });

  describe('leaving Fistful', () => {
    /** The desktop uploads something that the laptop has not heard of */
    async function uploadOnDesktop() {
      const other = await openPage(desktop);
      await turnOn(other);
      await other.loadSetupForSync();
      const turn = await other.startAccountTurn('questrade', '2');
      await (await turn.recordUpload([upload('t2')])).arrived();
      await turn.finish();
    }
    const uploads = (id) =>
      JSON.parse(laptop.questrade_accounts_list).find((one) => one.questradeAccount.id === id).uploadedTransactions;
    const signOut = (page) => {
      document.body.appendChild(page.createAccountLine({ personName: 'Sam Maple' }, vi.fn()));
      press('fistful-sign-out-button');
    };
    const isSignedOut = () => fistful.state.connection === null;

    it('first gets what other browsers uploaded', async () => {
      const page = await openPage(laptop);
      await turnOn(page);
      await uploadOnDesktop();
      fistful.use(laptop);
      document.body.innerHTML = '';
      signOut(page);
      await wait(isSignedOut);
      expect(uploads('2')).toMatchObject([{ id: 't2' }]);
      expect(uploads('1')).toMatchObject([{ id: 't1' }]);
    });

    it('asks for the key for that, and goes on without only when the user says so', async () => {
      await turnOn(await openPage(laptop));
      const page = await openPage(laptop);
      document.body.appendChild(page.createSetupCopySetting());
      press('setup-copy-turn-off');
      await wait(() => byId('setup-leave-unlock'));
      press('setup-leave-skip');
      await wait(() => !byId('setup-copy-turn-off').querySelector('input').disabled);
      expect(page.isSetupCopyOn()).toBe(true);
      press('setup-copy-turn-off');
      await wait(() => byId('setup-leave-without'));
      press('setup-leave-without');
      await wait(() => byId('setup-copy-turn-on'));
      expect(stored(laptop)).toHaveLength(3);
    });

    it('can be tried again while another browser is syncing', async () => {
      const page = await openPage(laptop);
      await turnOn(page);
      await sync(page, ['1']);
      fistful.turns.forEach((_turn, id) => fistful.turns.set(id, { turn: 'other', endsAt: 99 }));
      signOut(page);
      await wait(() => byId('setup-leave-retry'));
      press('setup-leave-retry');
      await wait(() => status().includes('Another browser'));
      expect(isSignedOut()).toBe(false);
      fistful.turns.clear();
      press('setup-leave-retry');
      await wait(isSignedOut);
    });

    it.each([
      ['keeps it here', 'setup-leave-keep', 3],
      ['leaves nothing here', 'setup-leave-nothing', 0],
    ])('%s when the user chooses that', async (_what, button, count) => {
      await openWithoutSetup();
      await uploadOnDesktop();
      const page = await openPage(laptop);
      await sync(page);
      signOut(page);
      await wait(() => byId(button));
      press(button);
      await wait(() => isSignedOut() && !laptop[STORAGE.FISTFUL_SETUP_ONLY]);
      expect(stored(laptop)).toHaveLength(count);
      if (count > 0) expect(uploads('2')).toMatchObject([{ id: 't2' }]);
      expect(page.isSetupCopyOn()).toBe(false);
    });
  });
});
