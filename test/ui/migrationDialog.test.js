import { webcrypto } from 'node:crypto';
import { CompressionStream } from 'node:stream/web';
import { callMonarchGraphQL } from '../../src/api/monarch';
import { STORAGE } from '../../src/core/config';
import {
  getMigrated,
  isMigrationAnswered,
  storeMigrated,
  storeUploadKeys,
} from '../../src/services/fistfulUploads/uploadKeys';
import { createUploadsSetting } from '../../src/ui/components/fistfulUploads';
import { offerMigrationBeforeSync, showMigration } from '../../src/ui/components/migrationDialog';
import toast from '../../src/ui/toast';
import { isSetupCopyOn } from '../../src/services/setup/setupCopy';
import { saveSetup, turnOnUploads } from '../../src/services/setup/setupSession';
import { createFakeFistful } from '../helpers/fakeFistful';
import { createFakeMonarch, monarchAccount, monarchRow } from '../helpers/monarchHistory';
import { UPLOAD_KEYS } from '../helpers/uploadKeys';

vi.mock('../../src/api/monarch', () => ({ callMonarchGraphQL: vi.fn() }));
vi.mock('../../src/ui/toast', () => ({ default: { show: vi.fn() } }));
vi.mock('../../src/services/setup/setupCopy', async (load) => ({ ...(await load()), isSetupCopyOn: vi.fn() }));
vi.mock('../../src/services/setup/setupSession', async (load) => ({
  ...(await load()),
  saveSetup: vi.fn(),
  turnOnUploads: vi.fn(),
}));
vi.mock('../../src/services/setup/setupParts', async (load) => ({
  ...(await load()),
  listMappings: vi.fn(() => [{ monarchId: 'm1', institution: 'Rogers Bank' }]),
}));

const byId = (id) => document.getElementById(id);
const press = (id) => byId(id).click();
const words = () => byId('migration-dialog')?.textContent ?? '';
const find = (id) => vi.waitFor(() => byId(id) ?? Promise.reject(new Error(`no ${id}`)), { timeout: 4000 });
const see = (text) => vi.waitFor(() => expect(words() || document.body.textContent).toContain(text), { timeout: 8000 });
const rows = (count, prefix) => Array.from({ length: count }, (_, index) => monarchRow(`${prefix}${index}`));

describe('the migration from Monarch', () => {
  let fistful;
  let monarch;
  const card = () => monarchAccount({ id: 'm1', displayName: 'Mastercard', mask: '4821', rows: rows(3, 'a') });
  const cash = () => monarchAccount({ id: 'm2', displayName: 'Chequing', mask: '6612', rows: rows(150, 'b') });
  const old = () =>
    monarchAccount({ id: 'm3', displayName: 'Savings', mask: '6613', deactivatedAt: '2025-01-01', rows: rows(2, 'c') });

  function use(...accounts) {
    monarch = createFakeMonarch(accounts);
    callMonarchGraphQL.mockImplementation(monarch.answer);
  }

  beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('CompressionStream', CompressionStream);
    document.body.innerHTML = '';
    fistful = createFakeFistful();
    fistful.use({ [STORAGE.FISTFUL_ENABLED]: true });
    fistful.state.connection = {
      person: { id: 'sam', name: 'Sam Maple' },
      browser: { id: 'browser', label: 'Firefox', expiresAt: '2099-01-01T00:00:00.000Z' },
      setup: true,
      uploads: true,
    };
    isSetupCopyOn.mockReturnValue(true);
    saveSetup.mockResolvedValue(true);
    turnOnUploads.mockImplementation(async () => {
      storeUploadKeys(UPLOAD_KEYS);
      return true;
    });
    window.open = vi.fn(() => ({ close: vi.fn() }));
    toast.show.mockClear();
    use(card(), cash(), old());
  });
  afterEach(() => vi.unstubAllGlobals());

  describe('before a sync', () => {
    it('brings everything, and then the sync goes on', async () => {
      const sync = offerMigrationBeforeSync();
      await see('155 transactions from 3 accounts');
      expect(words()).toContain('Migrate your Monarch data to Fistful?');
      press('migration-start-all');
      expect(new URL(window.open.mock.calls[0][0]).searchParams.get('for')).toBe('uploads');
      expect(words()).toContain('Use your passkey to encrypt 3 accounts.');
      await see('Migration complete');
      expect(words()).toContain('155 transactions from 3 accounts');
      expect(words()).toContain('New transactions follow with each sync.');
      expect(words()).not.toContain('left');
      press('migration-finish');
      await sync;
      expect(byId('migration-overlay')).toBeNull();
      expect([...getMigrated().values()].every(({ finished }) => finished)).toBe(true);
      expect(saveSetup).toHaveBeenCalled();
      await offerMigrationBeforeSync();
      expect(byId('migration-overlay')).toBeNull();
    });

    it('asks no more once it was skipped, and turns nothing on', async () => {
      const sync = offerMigrationBeforeSync();
      await see('155 transactions');
      press('migration-skip');
      await sync;
      expect(toast.show).toHaveBeenCalledWith('Skipped. You can migrate any time in Settings.', 'info');
      expect(isMigrationAnswered()).toBe(true);
      expect(turnOnUploads).not.toHaveBeenCalled();
      expect(fistful.sent).toEqual([]);
    });

    it('asks again when Monarch did not answer', async () => {
      monarch.state.isDown = true;
      const sync = offerMigrationBeforeSync();
      await see("Can't reach Monarch.");
      monarch.state.isDown = false;
      press('migration-retry');
      await see('155 transactions');
      monarch.state.isDown = true;
      byId('migration-dialog').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sync;
      expect(isMigrationAnswered()).toBe(true);
    });

    it('does not count a skip before anything could be read', async () => {
      monarch.state.isDown = true;
      const sync = offerMigrationBeforeSync();
      await see("Can't reach Monarch.");
      press('migration-skip');
      await sync;
      expect(isMigrationAnswered()).toBe(false);
    });

    it.each([
      ['nothing is synced to Fistful', () => isSetupCopyOn.mockReturnValue(false)],
      ['the account may not send transactions', () => delete fistful.state.connection.uploads],
      ['nobody is signed in', () => (fistful.state.connection = null)],
      ['Monarch has no transactions', () => use(monarchAccount({ rows: [] }))],
    ])('asks nothing when %s', async (_when, change) => {
      change();
      await offerMigrationBeforeSync();
      expect(byId('migration-overlay')).toBeNull();
      expect(toast.show).not.toHaveBeenCalled();
    });
  });

  describe('picking accounts', () => {
    const box = (id) => byId(id);
    const tick = (id) => box(id).click();
    beforeEach(async () => {
      showMigration('settings');
      await find('migration-accounts');
    });

    it('starts empty, with what is synced here on top', () => {
      expect(byId('migration-count').textContent).toBe('None selected');
      expect(byId('migration-start').disabled).toBe(true);
      const [first, second] = byId('migration-accounts').querySelectorAll(':scope > ul > li');
      expect(first.textContent).toContain('Rogers Bank0 of 1');
      expect(second.textContent).toContain('Tangerine0 of 2');
      expect(second.textContent).toContain('Chequing *6612150 transactions');
      expect(second.textContent).toContain('Savings *6613 Closed2 transactions');
      expect(second.querySelector('small').getAttribute('aria-label')).toBe('ending in 6612');
    });

    it('ticks an institution with its accounts, and shows when only some are', () => {
      tick('migration-institution-1');
      expect([box('migration-account-m2').checked, box('migration-account-m3').checked]).toEqual([true, true]);
      expect(byId('migration-start').textContent).toBe('Migrate 2 accounts');
      expect(byId('migration-count').textContent).toBe('152 transactions');
      expect(box('migration-all').indeterminate).toBe(true);
      tick('migration-account-m3');
      expect(box('migration-institution-1').indeterminate).toBe(true);
      expect(byId('migration-start').textContent).toBe('Migrate 1 account');
      tick('migration-all');
      expect(byId('migration-count').textContent).toBe('155 transactions');
      tick('migration-all');
      expect(byId('migration-start').disabled).toBe(true);
    });

    it('filters by name, digits or label, and an institution then ticks only what is shown', () => {
      const type = (text) => {
        byId('migration-filter').value = text;
        byId('migration-filter').dispatchEvent(new Event('input'));
      };
      type('*6612');
      expect(box('migration-account-m3')).toBeNull();
      expect(document.querySelector('mark').textContent).toBe('6612');
      expect(byId('migration-dialog').textContent).toContain('All matching');
      tick('migration-institution-1');
      type('');
      expect([box('migration-account-m2').checked, box('migration-account-m3').checked]).toEqual([true, false]);
      type('closed tangerine');
      expect(box('migration-account-m3')).not.toBeNull();
      expect(box('migration-account-m2')).toBeNull();
      type('nothing like it');
      expect(words()).toContain('No accounts match.');
      press('migration-filter-clear');
      expect(box('migration-account-m1')).not.toBeNull();
    });

    it('opens and closes an institution', () => {
      press('migration-institution-1-toggle');
      expect(box('migration-account-m2')).toBeNull();
      expect(byId('migration-institution-1-toggle').getAttribute('aria-expanded')).toBe('false');
      press('migration-institution-1-toggle');
      expect(box('migration-account-m2')).not.toBeNull();
    });

    it('copies only what is ticked, and does not offer that again', async () => {
      tick('migration-account-m1');
      press('migration-start');
      await see('Migration complete');
      expect(words()).toContain('2 accounts left. Migrate more any time in Settings.');
      expect([...getMigrated().keys()]).toEqual(['m1']);
      press('migration-finish');
      showMigration('settings');
      await find('migration-accounts');
      expect(box('migration-account-m1')).toMatchObject({ checked: true, disabled: true });
      expect(words()).toContain('Mastercard *4821 Migrated');
      tick('migration-all');
      expect(byId('migration-start').textContent).toBe('Migrate 2 accounts');
    });

    it('comes back here when the passkey was not used', async () => {
      tick('migration-account-m1');
      let give;
      turnOnUploads.mockImplementation((_code, signal) => {
        const stopped = new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve(false));
        });
        return Promise.race([stopped, new Promise((resolve) => (give = resolve))]);
      });
      press('migration-start');
      press('migration-passkey-cancel');
      await find('migration-accounts');
      expect(byId('fistful-status')).toBeNull();
      expect(box('migration-account-m1').checked).toBe(true);
      press('migration-start');
      give(false);
      await see("Couldn't turn it on. Try again.");
      window.open = vi.fn(() => null);
      press('migration-start');
      await find('migration-accounts');
      expect(toast.show).toHaveBeenCalledWith('Popup blocked. Allow popups and try again.', 'error', 5000);
      expect(getMigrated().size).toBe(0);
      press('migration-back');
      expect(byId('migration-overlay')).toBeNull();
    });
  });

  describe('in the settings', () => {
    const text = () => byId('fistful-migrate-text').textContent;
    const open = () => document.body.replaceChildren(createUploadsSetting());

    it('goes on where it was stopped', async () => {
      open();
      expect(text()).toBe('Migrate from MonarchTransactions, categories, tags and notes');
      press('fistful-migrate');
      await find('migration-accounts');
      byId('migration-all').click();
      const send = vi.spyOn(monarch, 'answer');
      callMonarchGraphQL.mockImplementation(async (operation, ...rest) => {
        if (operation === 'Common_GetHistoryPage') byId('migration-pause')?.click();
        return send(operation, ...rest);
      });
      press('migration-start');
      await see('Migration paused');
      expect(byId('fistful-status')).toBeNull();
      expect(words()).toMatch(/\d+ of 155 transactions/);
      callMonarchGraphQL.mockImplementation(monarch.answer);
      press('migration-later');
      await vi.waitFor(() => expect(text()).toMatch(/Paused at \d+ of 15\d transactions/));
      expect(toast.show).toHaveBeenCalledWith('Paused. Resume in Settings.', 'info');
      expect(byId('fistful-migrate').textContent).toBe('Resume');
      expect(byId('fistful-uploads-switch').querySelector('input').checked).toBe(true);
      press('fistful-migrate');
      await see('Migration complete');
      press('migration-finish');
      await vi.waitFor(() => expect(text()).toBe('Migrate from MonarchAll 3 accounts migrated'));
      expect(byId('fistful-migrate')).toBeNull();
      expect(byId('fistful-migrate-again').textContent).toBe('Migrate again');
    });

    it('offers nothing to migrate again when all of that is gone from Monarch', async () => {
      storeUploadKeys(UPLOAD_KEYS);
      storeMigrated('gone', { household: UPLOAD_KEYS.household, total: 3, copied: 3, finished: '2026-01-01' });
      open();
      await vi.waitFor(() => expect(text()).toBe('Migrate from Monarch0 of 3 accounts migrated'));
      expect(byId('fistful-migrate')).not.toBeNull();
      expect(byId('fistful-migrate-again')).toBeNull();
    });

    it('brings what was migrated once more, and only that', async () => {
      storeUploadKeys(UPLOAD_KEYS);
      for (const [id, total] of [
        ['m1', 3],
        ['m3', 2],
      ]) {
        storeMigrated(id, { household: UPLOAD_KEYS.household, total, copied: total, finished: '2026-01-01' });
      }
      open();
      await vi.waitFor(() => expect(text()).toBe('Migrate from Monarch2 of 3 accounts migrated'));
      expect(byId('fistful-migrate').textContent).toBe('Migrate more');
      press('fistful-migrate-again');
      await find('migration-accounts');
      expect(words()).toContain('Migrate againUpdates what changed in Monarch. Nothing is duplicated.');
      expect(byId('migration-account-m2')).toBeNull();
      expect(byId('migration-all').checked).toBe(true);
      expect(byId('migration-start').textContent).toBe('Migrate 2 accounts');
      byId('migration-account-m3').click();
      press('migration-start');
      await see('Migration complete');
      expect(words()).toContain('3 transactions checked in 1 account');
      expect(words()).toContain('Changes from Monarch are in Fistful.');
      expect(words()).toContain('1 account left. Migrate more any time in Settings.');
      expect(getMigrated().get('m1').finished).not.toBe('2026-01-01');
      expect(getMigrated().get('m3').finished).toBe('2026-01-01');
      expect(getMigrated().has('m2')).toBe(false);
    });

    it('says who did not answer, and tries again', async () => {
      storeUploadKeys(UPLOAD_KEYS);
      open();
      press('fistful-migrate');
      await find('migration-accounts');
      byId('migration-account-m1').click();
      fistful.state.refuses = [403, { type: 'not_allowed' }];
      press('migration-start');
      await see('Fistful refused the transactions.');
      fistful.state.refuses = undefined;
      press('migration-resume');
      await see('Migration complete');
      press('migration-finish');
      await vi.waitFor(() => expect(text()).toBe('Migrate from Monarch1 of 3 accounts migrated'));
      expect(byId('fistful-migrate').textContent).toBe('Migrate more');
      monarch.state.isDown = true;
      open();
      press('fistful-migrate');
      await see("Can't reach Monarch.");
      press('migration-cancel');
      await vi.waitFor(() => expect(byId('migration-overlay')).toBeNull());
      expect(text()).toBe('Migrate from Monarch1 account migrated');
    });

    it('leaves the last screen as soon as it starts', async () => {
      storeUploadKeys(UPLOAD_KEYS);
      open();
      press('fistful-migrate');
      await find('migration-accounts');
      byId('migration-account-m1').click();
      press('migration-start');
      expect(byId('migration-start')).toBeNull();
      expect(byId('migration-pause')).not.toBeNull();
      expect(words()).toContain('0 of 3 transactions');
      await see('Migration complete');
    });

    it('forgets an account that is gone from Monarch, and offers the others', async () => {
      storeUploadKeys(UPLOAD_KEYS);
      const { queueMigration } = await import('../../src/services/migration/migrate');
      queueMigration([{ id: 'gone', transactions: 9 }], 'house');
      open();
      expect(text()).toContain('Paused at 0 of 9 transactions');
      press('fistful-migrate');
      await find('migration-accounts');
      press('migration-back');
      await vi.waitFor(() => expect(text()).toContain('Transactions, categories'));
      expect(getMigrated().size).toBe(0);
    });

    it('needs the passkey again to go on after transaction sync was turned off', async () => {
      storeUploadKeys(UPLOAD_KEYS);
      const { queueMigration } = await import('../../src/services/migration/migrate');
      queueMigration([{ id: 'm1', transactions: 3 }], 'house');
      storeUploadKeys(null);
      open();
      press('fistful-migrate');
      await find('migration-unlock');
      expect(window.open).not.toHaveBeenCalled();
      press('migration-unlock');
      // Inside the click, or the browser blocks it
      expect(window.open).toHaveBeenCalledTimes(1);
      await see('Migration complete');
      expect(turnOnUploads).toHaveBeenCalledTimes(1);
    });
  });

  it('counts files that stay in Monarch', async () => {
    const [first, ...others] = rows(3, 'a');
    use(monarchAccount({ id: 'm1', rows: [{ ...first, attachments: [{ id: 'f' }] }, ...others] }));
    const sync = offerMigrationBeforeSync();
    await see('3 transactions from 1 account');
    press('migration-start-all');
    await see("1 attachment stays in Monarch. Fistful can't store files yet.");
    press('migration-finish');
    await sync;
  });
});
