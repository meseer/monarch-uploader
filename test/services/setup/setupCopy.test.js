import { webcrypto } from 'node:crypto';
import { registerIntegration, clearRegistry } from '../../../src/core/integrationRegistry';
import { setCategoryMapping } from '../../../src/services/common/configStore';
import { AVAILABLE_INTEGRATIONS } from '../../../src/integrations';
import questrade from '../../../src/integrations/questrade/manifest';
import rogersbank from '../../../src/integrations/rogersbank/manifest';
import { STORAGE } from '../../../src/core/config';
import {
  acceptNewSetupKey,
  forgetSetupCopy,
  getSetupCopyState,
  hasUnsavedSetup,
  isSetupCopyOn,
  noticeLostSetup,
  OldSetupKeyError,
  OtherPersonError,
  startSetupCopy,
  updateSetupCopy,
} from '../../../src/services/setup/setupCopy';
import { createSetupLock } from '../../../src/services/setup/setupLock';
import { createFakeFistful } from '../../helpers/fakeFistful';

const KEY = '11'.repeat(32);
const account = (id, more = {}) => ({
  questradeAccount: { id, nickname: `Account ${id}` },
  monarchAccount: { id: `m${id}`, displayName: 'TFSA' },
  syncEnabled: true,
  ...more,
});
const setup = ({
  accounts = [account('1'), account('2')],
  settings = { lookbackDays: 3 },
  categoryMappings = { Groceries: 'Food' },
  ...others
} = {}) => ({
  questrade_config: JSON.stringify({ settings, categoryMappings, ...others }),
  questrade_accounts_list: JSON.stringify(accounts),
});

beforeAll(() => vi.stubGlobal('crypto', webcrypto));
afterAll(() => vi.unstubAllGlobals());

describe('setup copy', () => {
  let fistful;
  let lock;
  let laptop;
  let desktop;
  const config = (browser) => JSON.parse(browser.questrade_config);
  const accounts = (browser) => JSON.parse(browser.questrade_accounts_list);
  const change = (browser, edit) => {
    const now = config(browser);
    edit(now);
    browser.questrade_config = JSON.stringify(now);
  };
  const changeAccounts = (browser, edit) => {
    browser.questrade_accounts_list = JSON.stringify(edit(accounts(browser)));
  };
  const start = (browser, person = 'sam') => {
    fistful.use(browser);
    return startSetupCopy(person, lock);
  };
  const update = (browser, key = lock, person = 'sam') => {
    fistful.use(browser);
    return updateSetupCopy(person, key);
  };
  const lastSave = () => fistful.requests.filter(({ what }) => what === 'PUT setup').at(-1).body.changes;
  const countSaves = () => fistful.requests.filter(({ what }) => what === 'PUT setup').length;

  beforeEach(async () => {
    clearRegistry();
    [questrade, rogersbank].forEach((manifest) =>
      registerIntegration({ manifest, api: {}, auth: {}, injectionPoint: {} }),
    );
    fistful = createFakeFistful();
    lock = await createSetupLock(KEY);
    laptop = setup();
    desktop = {};
  });

  it('is off, and asks Fistful nothing, until it is turned on', async () => {
    await update(laptop);
    expect(fistful.requests).toEqual([]);
    expect([isSetupCopyOn(), getSetupCopyState(), hasUnsavedSetup(true)]).toEqual([false, null, false]);
  });

  it('comes back whole in an empty browser', async () => {
    laptop = setup({ holdingsMappings: { AAPL: { symbol: 'AAPL' } } });
    await start(laptop);
    await start(desktop);
    expect(config(desktop)).toEqual(config(laptop));
    expect(accounts(desktop)).toEqual(accounts(laptop));
    expect(hasUnsavedSetup(true)).toBe(false);
  });

  it('shows Fistful the settings, and nothing about accounts', async () => {
    await start(laptop);
    const sent = JSON.stringify(fistful.requests);
    expect(sent).toContain('lookbackDays');
    expect(sent).not.toMatch(/nickname|TFSA|Account 1|monarchAccount|account-/);
  });

  it('shows Fistful no category choice, because it can name a shop', async () => {
    clearRegistry();
    AVAILABLE_INTEGRATIONS.forEach(({ manifest }) =>
      registerIntegration({ manifest, api: {}, auth: {}, injectionPoint: {} }),
    );
    fistful.use(laptop);
    AVAILABLE_INTEGRATIONS.forEach(({ manifest }) => setCategoryMapping(manifest.id, 'DR SMITH CLINIC', 'Medical'));
    await start(laptop);
    await start(desktop);
    AVAILABLE_INTEGRATIONS.forEach(({ manifest }) => {
      expect(JSON.parse(desktop[manifest.storageKeys.config]).categoryMappings).toMatchObject({
        'DR SMITH CLINIC': 'Medical',
      });
    });
    expect(JSON.stringify(fistful.requests)).not.toMatch(/SMITH|Medical|Groceries|categories-/);
  });

  it('keeps old credentials and the record of uploads in this browser', async () => {
    laptop = setup({
      auth: { token: 'secret' },
      accounts: [account('1', { uploadedTransactions: [{ id: 't1', date: '2026-01-01' }] })],
    });
    await start(laptop);
    await start(desktop);
    expect(desktop.questrade_config + desktop.questrade_accounts_list).not.toMatch(/secret|t1/);
    changeAccounts(desktop, ([one]) => [{ ...one, syncEnabled: false }]);
    await update(desktop);
    await update(laptop);
    expect(accounts(laptop)[0]).toMatchObject({ syncEnabled: false, uploadedTransactions: [{ id: 't1' }] });
    expect(config(laptop).auth).toEqual({ token: 'secret' });
  });

  it('saves only what changed, and nothing when nothing did', async () => {
    await start(laptop);
    const before = countSaves();
    await update(laptop);
    expect(countSaves()).toBe(before);
    change(laptop, (c) => {
      c.settings.lookbackDays = 9;
    });
    await update(laptop);
    expect(lastSave()).toEqual([{ id: 'settings-questrade', replaces: 1, format: 1, open: '{"lookbackDays":9}' }]);
  });

  it('keeps no earlier copy of what only moved on with a sync', async () => {
    await start(laptop);
    changeAccounts(laptop, ([one, two]) => [
      { ...one, lastSyncDate: '2026-01-02', monarchAccount: { ...one.monarchAccount, currentBalance: 7 } },
      { ...two, syncEnabled: false },
    ]);
    await update(laptop);
    expect(lastSave().map(({ keepOld }) => keepOld)).toEqual([false, undefined]);
  });

  describe('with two browsers', () => {
    beforeEach(async () => {
      await start(laptop);
      await start(desktop);
    });

    it('keeps what each of them changed', async () => {
      change(laptop, (c) => {
        c.settings.lookbackDays = 5;
        c.categoryMappings.Fuel = 'Gas';
      });
      change(desktop, (c) => {
        c.settings.notes = true;
        c.categoryMappings.Rent = 'Housing';
      });
      changeAccounts(desktop, ([one, two]) => [one, { ...two, syncEnabled: false }]);
      await update(laptop);
      await update(desktop);
      await update(laptop);
      expect(config(laptop)).toEqual({
        settings: { lookbackDays: 5, notes: true },
        categoryMappings: { Groceries: 'Food', Fuel: 'Gas', Rent: 'Housing' },
      });
      expect(config(desktop)).toEqual(config(laptop));
      expect(accounts(laptop)[1].syncEnabled).toBe(false);
    });

    it('lets the later save win when both changed the same setting', async () => {
      change(laptop, (c) => {
        c.settings.lookbackDays = 5;
      });
      change(desktop, (c) => {
        c.settings.lookbackDays = 6;
      });
      await update(laptop);
      await update(desktop);
      await update(laptop);
      expect(config(laptop).settings.lookbackDays).toBe(6);
    });

    it('takes in a save that came between its own reading and saving', async () => {
      change(laptop, (c) => {
        c.settings.lookbackDays = 5;
      });
      change(desktop, (c) => {
        c.settings.notes = true;
      });
      let isFirst = true;
      fistful.state.before = (what) => {
        if (what !== 'PUT setup' || !isFirst) return;
        isFirst = false;
        fistful.state.revision += 1;
        fistful.parts.set('settings-questrade', {
          id: 'settings-questrade',
          version: fistful.state.revision,
          format: 1,
          open: '{"lookbackDays":3,"tags":"x"}',
        });
      };
      await update(desktop);
      expect(config(desktop).settings).toEqual({ lookbackDays: 3, notes: true, tags: 'x' });
      await update(laptop);
      expect(config(laptop).settings).toEqual({ lookbackDays: 5, notes: true, tags: 'x' });
    });

    it('removes an account everywhere, unless another browser changed it since', async () => {
      changeAccounts(laptop, ([one]) => [one]);
      await update(laptop);
      await update(desktop);
      expect(accounts(desktop).map(({ questradeAccount }) => questradeAccount.id)).toEqual(['1']);
      changeAccounts(laptop, () => []);
      changeAccounts(desktop, ([one]) => [{ ...one, syncEnabled: false }]);
      await update(laptop);
      await update(desktop);
      await update(laptop);
      expect(accounts(laptop)).toEqual([expect.objectContaining({ syncEnabled: false })]);
    });

    it('removes a mapping, and brings back one that was added again', async () => {
      change(laptop, (c) => {
        delete c.categoryMappings.Groceries;
      });
      await update(laptop);
      await update(desktop);
      expect(config(desktop).categoryMappings).toEqual({});
      change(desktop, (c) => {
        c.categoryMappings = { Groceries: 'Other' };
      });
      await update(desktop);
      await update(laptop);
      expect(config(laptop).categoryMappings).toEqual({ Groceries: 'Other' });
    });

    it('removes the last holdings mapping, and leaves the settings beside it', async () => {
      change(laptop, (c) => {
        c.holdingsMappings = { AAPL: { symbol: 'AAPL' } };
      });
      await update(laptop);
      await update(desktop);
      expect(config(desktop).holdingsMappings).toEqual({ AAPL: { symbol: 'AAPL' } });
      change(desktop, (c) => {
        delete c.holdingsMappings;
      });
      await update(desktop);
      await update(laptop);
      expect(config(laptop)).toEqual({ settings: { lookbackDays: 3 }, categoryMappings: { Groceries: 'Food' } });
    });

    it('goes back to the truth when this browser lost what it saved', async () => {
      const lost = structuredClone(laptop);
      change(laptop, (c) => {
        c.settings.lookbackDays = 5;
      });
      await update(laptop);
      await update(lost);
      expect(config(lost).settings.lookbackDays).toBe(5);
    });

    it('puts a wiped browser together again', async () => {
      const wiped = {};
      await start(wiped);
      expect(accounts(wiped)).toEqual(accounts(desktop));
    });
  });

  it('fills gaps from both sides when two setups meet, and prefers Fistful where they differ', async () => {
    await start(laptop);
    desktop = setup({
      accounts: [account('2', { syncEnabled: false }), account('3')],
      settings: { lookbackDays: 8, notes: true },
    });
    await start(desktop);
    expect(config(desktop).settings).toEqual({ lookbackDays: 3, notes: true });
    expect(accounts(desktop).map(({ questradeAccount, syncEnabled }) => [questradeAccount.id, syncEnabled])).toEqual([
      ['2', true],
      ['3', true],
      ['1', true],
    ]);
  });

  it('sends nothing to somebody else who signed in here, until they turn it on themselves', async () => {
    await start(laptop);
    change(laptop, (c) => {
      c.settings.lookbackDays = 5;
    });
    const before = fistful.requests.length;
    await expect(update(laptop, lock, 'robin')).rejects.toThrow(OtherPersonError);
    expect(fistful.requests).toHaveLength(before);
    await start(laptop, 'robin');
    expect(fistful.requests.length).toBeGreaterThan(before);
  });

  describe('when the storage lost a value', () => {
    const ids = (browser) =>
      accounts(browser)
        .map(({ questradeAccount }) => questradeAccount.id)
        .sort();

    beforeEach(async () => {
      await start(laptop);
      await start(desktop);
    });

    it.each([
      [
        'is gone',
        (browser) => {
          delete browser.questrade_accounts_list;
        },
      ],
      [
        'was cut short',
        (browser) => {
          browser.questrade_accounts_list = browser.questrade_accounts_list.slice(0, 40);
        },
      ],
      [
        'is something else',
        (browser) => {
          browser.questrade_accounts_list = '{}';
        },
      ],
    ])('brings the accounts back when their list %s, and removes none elsewhere', async (_what, lose) => {
      lose(laptop);
      fistful.use(laptop);
      expect(hasUnsavedSetup(true)).toBe(true);
      await update(laptop);
      await update(desktop);
      expect([ids(laptop), ids(desktop)]).toEqual([
        ['1', '2'],
        ['1', '2'],
      ]);
    });

    it('brings settings and categories back, and changes nothing elsewhere', async () => {
      delete laptop.questrade_config;
      await update(laptop);
      await update(desktop);
      expect(config(laptop)).toEqual({ settings: { lookbackDays: 3 }, categoryMappings: { Groceries: 'Food' } });
      expect(config(desktop)).toEqual(config(laptop));
    });

    it('is not fooled when the page fills the list again before the next save', async () => {
      delete laptop.questrade_accounts_list;
      fistful.use(laptop);
      noticeLostSetup();
      laptop.questrade_accounts_list = JSON.stringify([{ questradeAccount: { id: '1', nickname: 'Account 1' } }]);
      await update(laptop);
      await update(desktop);
      expect(ids(desktop)).toEqual(['1', '2']);
      expect(accounts(laptop).find(({ questradeAccount }) => questradeAccount.id === '1').monarchAccount.id).toBe('m1');
    });

    it('waits for the key to bring accounts back, and removes none meanwhile', async () => {
      delete laptop.questrade_accounts_list;
      await update(laptop, null);
      await update(desktop);
      expect(ids(desktop)).toEqual(['1', '2']);
      await update(laptop);
      expect(ids(laptop)).toEqual(['1', '2']);
    });

    it('still removes everything when the user did that', async () => {
      laptop.questrade_accounts_list = '[]';
      await update(laptop);
      await update(desktop);
      expect(accounts(desktop)).toEqual([]);
    });
  });

  describe('the choice not to share how syncs go', () => {
    it('counts in every browser, and can be taken back in any', async () => {
      laptop.sync_sharing_off = true;
      await start(laptop);
      desktop = { ...setup(), sync_sharing_off: false };
      await start(desktop);
      expect(desktop.sync_sharing_off).toBe(true);
      desktop.sync_sharing_off = false;
      await update(desktop);
      await update(laptop);
      expect(laptop.sync_sharing_off).toBe(false);
    });

    it('counts when only the browser that joins has it', async () => {
      laptop.sync_sharing_off = false;
      await start(laptop);
      desktop = { ...setup(), sync_sharing_off: true };
      await start(desktop);
      await update(laptop);
      expect(laptop.sync_sharing_off).toBe(true);
    });

    it('comes back when the storage lost it', async () => {
      laptop.sync_sharing_off = true;
      await start(laptop);
      delete laptop.sync_sharing_off;
      await update(laptop);
      expect(laptop.sync_sharing_off).toBe(true);
    });
  });

  describe('without the key', () => {
    it('saves and takes in settings, and leaves accounts for later', async () => {
      await start(laptop);
      await start(desktop);
      change(laptop, (c) => {
        c.settings.lookbackDays = 5;
      });
      changeAccounts(laptop, ([one, two]) => [{ ...one, syncEnabled: false }, two]);
      await update(laptop, null);
      expect([hasUnsavedSetup(false), hasUnsavedSetup(true)]).toEqual([false, true]);
      await update(desktop, null);
      expect(config(desktop).settings.lookbackDays).toBe(5);
      await update(laptop);
      await update(desktop);
      expect(accounts(desktop)[0].syncEnabled).toBe(false);
    });
  });

  it('leaves alone what a newer version saved, and says so', async () => {
    await start(laptop);
    fistful.state.revision += 1;
    fistful.parts.set('settings-questrade', {
      id: 'settings-questrade',
      version: fistful.state.revision,
      format: 2,
      open: '[]',
    });
    fistful.parts.set('settings-newbank', {
      id: 'settings-newbank',
      version: fistful.state.revision,
      format: 1,
      open: '{"a":1}',
    });
    change(laptop, (c) => {
      c.settings.lookbackDays = 5;
    });
    await update(laptop);
    expect(fistful.parts.get('settings-questrade').format).toBe(2);
    expect(fistful.parts.get('settings-newbank').open).toBe('{"a":1}');
    expect(getSetupCopyState().needsUpdate).toBe(true);
  });

  describe('a part that an earlier version left out', () => {
    const uploads = (browser) => browser[STORAGE.FISTFUL_UPLOADS];
    const KEYS = '{"uploads":{"household":"h"}}';
    /** The browser synced with an earlier version after another one had turned sending on */
    async function skipPart(edit) {
      await start(laptop);
      await start(desktop);
      laptop[STORAGE.FISTFUL_UPLOADS] = KEYS;
      await update(laptop);
      edit(desktop[STORAGE.FISTFUL_SETUP_COPY]);
      desktop[STORAGE.FISTFUL_SETUP_COPY].revision = fistful.state.revision;
    }

    it('arrives after the update, once', async () => {
      await skipPart((agreement) => delete agreement.partsVersion);
      await update(desktop);
      expect(uploads(desktop)).toBe(KEYS);
      const { revision } = fistful.state;
      await update(desktop);
      expect(fistful.state.revision).toBe(revision);
    });

    it('stays closed without the key, and arrives with it', async () => {
      await skipPart((agreement) => delete agreement.partsVersion);
      await update(desktop, null);
      expect(uploads(desktop)).toBeUndefined();
      await update(desktop);
      expect(uploads(desktop)).toBe(KEYS);
    });

    it('does not stop the browser that saves its own', async () => {
      await skipPart(() => {});
      desktop[STORAGE.FISTFUL_UPLOADS] = '{"uploads":{"household":"h","generation":2}}';
      await update(desktop);
      await update(laptop);
      expect(uploads(desktop)).toBe(uploads(laptop));
    });
  });

  it('takes in what was removed meanwhile when it reads everything again', async () => {
    await start(laptop);
    await start(desktop);
    changeAccounts(laptop, (list) => list.slice(0, 1));
    change(laptop, (now) => delete now.categoryMappings.Groceries);
    await update(laptop);
    delete desktop[STORAGE.FISTFUL_SETUP_COPY].partsVersion;
    await update(desktop);
    expect(accounts(desktop)).toHaveLength(1);
    expect(config(desktop).categoryMappings).toEqual({});

    // One that changed here since stays, and goes to the other
    changeAccounts(laptop, () => []);
    await update(laptop);
    delete desktop[STORAGE.FISTFUL_SETUP_COPY].partsVersion;
    changeAccounts(desktop, ([one]) => [{ ...one, syncEnabled: false }]);
    await update(desktop);
    await update(laptop);
    expect(accounts(laptop)).toEqual([account('1', { syncEnabled: false })]);
  });

  it('adds an account again in a new browser after another one removed it', async () => {
    await start(laptop);
    changeAccounts(laptop, (list) => list.slice(0, 1));
    await update(laptop);
    await start(desktop);
    changeAccounts(desktop, (list) => [...list, account('2')]);
    await update(desktop);
    await update(laptop);
    expect(accounts(laptop)).toHaveLength(2);
  });

  it('turns sending on again in a new browser after another one turned it off', async () => {
    laptop[STORAGE.FISTFUL_UPLOADS] = '{"uploads":{"household":"h"}}';
    await start(laptop);
    laptop[STORAGE.FISTFUL_UPLOADS] = '{}';
    await update(laptop);
    await start(desktop);
    desktop[STORAGE.FISTFUL_UPLOADS] = '{"uploads":{"household":"h"}}';
    await update(desktop);
    await update(laptop);
    expect(laptop[STORAGE.FISTFUL_UPLOADS]).toBe('{"uploads":{"household":"h"}}');
  });

  it('takes no part for another version of itself', async () => {
    await start(laptop);
    const [id, part] = [...fistful.parts].find(([, { locked }]) => locked);
    fistful.parts.set(id, { ...part, format: 0 });
    await expect(start(desktop)).rejects.toThrow('locked with another key');
  });

  describe('after the user made a new key', () => {
    let newLock;

    beforeEach(async () => {
      await start(laptop);
      fistful.changeKey();
      newLock = await createSetupLock('22'.repeat(32));
    });

    it('saves accounts again with that one', async () => {
      await update(laptop, newLock);
      lock = newLock;
      await start(desktop);
      expect(accounts(desktop)).toHaveLength(2);
    });

    it('saves nothing with the old one', async () => {
      const before = countSaves();
      await expect(update(laptop)).rejects.toThrow(OldSetupKeyError);
      expect(countSaves()).toBe(before);
    });

    it('notices that the old one opens nothing', async () => {
      await update(laptop, newLock);
      await expect(start(desktop)).rejects.toThrow(OldSetupKeyError);
      lock = await createSetupLock(KEY);
      await expect(start(desktop)).rejects.toThrow(OldSetupKeyError);
      expect(desktop.questrade_accounts_list).toBeUndefined();
    });
  });

  it('changes nothing when a new key is accepted while the setup is kept in this browser', async () => {
    await start(laptop);
    const before = structuredClone(laptop);

    acceptNewSetupKey();

    expect(laptop).toEqual(before);
    expect(laptop[STORAGE.FISTFUL_SETUP_ONLY]).toBeUndefined();
  });

  it('changes nothing here when Fistful is out of reach, and catches up later', async () => {
    await start(laptop);
    change(laptop, (c) => {
      c.settings.lookbackDays = 5;
    });
    const before = structuredClone(laptop);
    fistful.state.isDown = true;
    await expect(update(laptop)).rejects.toThrow();
    expect(laptop).toEqual(before);
    fistful.state.isDown = false;
    await update(laptop);
    expect(fistful.parts.get('settings-questrade').open).toContain('5');
  });

  it('takes a setup that can not be read for an empty one', async () => {
    await start(laptop);
    const broken = { questrade_config: '{"settings":', questrade_accounts_list: '"nothing"' };
    await start(broken);
    expect(config(broken).settings).toEqual({ lookbackDays: 3 });
    expect(accounts(broken)).toHaveLength(2);
  });

  it('stops when it is turned off in the middle of a save', async () => {
    await start(laptop);
    change(laptop, (c) => {
      c.settings.lookbackDays = 5;
    });
    fistful.state.before = (what) => {
      if (what === 'PUT setup') forgetSetupCopy();
    };
    await update(laptop);
    expect(isSetupCopyOn()).toBe(false);
  });

  it('does not go on for ever when the other side never stops changing', async () => {
    await start(laptop);
    change(laptop, (c) => {
      c.settings.lookbackDays = 5;
    });
    fistful.state.before = (what) => {
      if (what !== 'PUT setup') return;
      fistful.state.revision += 1;
      const part = fistful.parts.get('settings-questrade');
      fistful.parts.set(part.id, { ...part, version: fistful.state.revision });
    };
    await expect(update(laptop)).rejects.toThrow('both sides');
  });
});
