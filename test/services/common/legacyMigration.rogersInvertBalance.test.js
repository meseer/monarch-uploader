/**
 * Tests for saving the Rogers Bank invertBalance setting where older versions
 * left it implicit (migrateRogersBankInvertBalance).
 *
 * Older versions negated the balance only for a Monarch account the uploader
 * created, and saved the derived setting on the next sync. The modular sync
 * reads the saved setting only, so startup saves it.
 */

import { migrateRogersBankInvertBalance, migrateAllLegacyStorage } from '../../../src/services/common/legacyMigration';
import { useInMemoryGmStorage } from '../../helpers/rogersBankPage';

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

const KEY = 'rogersbank_accounts_list';
const stored = (store) => JSON.parse(store.get(KEY));

describe('migrateRogersBankInvertBalance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('derives the setting from whether the uploader created the Monarch account', () => {
    const store = useInMemoryGmStorage({
      [KEY]: JSON.stringify([
        { rogersbankAccount: { id: 'a' }, monarchAccount: { id: 'm-1', newlyCreated: true } },
        { rogersbankAccount: { id: 'b' }, monarchAccount: { id: 'm-2' } },
        { rogersbankAccount: { id: 'c' }, monarchAccount: null },
      ]),
    });

    expect(migrateRogersBankInvertBalance()).toBe(3);
    expect(stored(store).map((account) => account.invertBalance)).toEqual([true, false, false]);
  });

  test('keeps a saved setting, and writes nothing when every account has one', () => {
    const accounts = [
      { rogersbankAccount: { id: 'a' }, monarchAccount: { newlyCreated: true }, invertBalance: false },
      { rogersbankAccount: { id: 'b' }, invertBalance: true },
    ];
    const store = useInMemoryGmStorage({ [KEY]: JSON.stringify(accounts) });

    expect(migrateRogersBankInvertBalance()).toBe(0);
    expect(GM_setValue).not.toHaveBeenCalled();
    expect(stored(store)).toEqual(accounts);
  });

  test('only updates the accounts that lack the setting', () => {
    const store = useInMemoryGmStorage({
      [KEY]: JSON.stringify([
        { rogersbankAccount: { id: 'a' }, invertBalance: true },
        { rogersbankAccount: { id: 'b' }, monarchAccount: { newlyCreated: true } },
      ]),
    });

    expect(migrateRogersBankInvertBalance()).toBe(1);
    expect(stored(store).map((account) => account.invertBalance)).toEqual([true, true]);
  });

  test('does nothing without a Rogers Bank accounts list', () => {
    useInMemoryGmStorage();

    expect(migrateRogersBankInvertBalance()).toBe(0);
    expect(GM_setValue).not.toHaveBeenCalled();
  });

  test.each([
    ['not JSON', '{oops'],
    ['not a list', JSON.stringify({ rogersbankAccount: { id: 'a' } })],
  ])('leaves a list that is %s untouched', (_label, raw) => {
    const store = useInMemoryGmStorage({ [KEY]: raw });

    expect(migrateRogersBankInvertBalance()).toBe(0);
    expect(store.get(KEY)).toBe(raw);
  });

  test('skips entries that are not accounts', () => {
    const store = useInMemoryGmStorage({ [KEY]: JSON.stringify([null, { rogersbankAccount: { id: 'a' } }]) });

    expect(migrateRogersBankInvertBalance()).toBe(1);
    expect(stored(store)).toEqual([null, { rogersbankAccount: { id: 'a' }, invertBalance: false }]);
  });

  test('runs at startup', () => {
    const store = useInMemoryGmStorage({ [KEY]: JSON.stringify([{ rogersbankAccount: { id: 'a' } }]) });

    migrateAllLegacyStorage();

    expect(stored(store)[0].invertBalance).toBe(false);
  });
});
