/**
 * Tests for the one-time conversion of the Rogers Bank invertBalance setting
 * to the standard meaning (migrateRogersBankBalanceSign).
 *
 * The legacy integration read the setting backwards (off = upload the amount
 * owed as reported). Flipping every saved value keeps each account uploading
 * the sign it did. Runs against the real configStore and an in-memory GM store.
 */

import { migrateRogersBankBalanceSign, migrateAllLegacyStorage } from '../../../src/services/common/legacyMigration';
import { useInMemoryGmStorage } from '../../helpers/rogersBankPage';

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

const KEY = 'rogersbank_accounts_list';
const stored = (store) => JSON.parse(store.get(KEY));
const marker = (store) => JSON.parse(store.get('rogersbank_config') || '{}').settings?.balanceSignConvention;

describe('migrateRogersBankBalanceSign', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('flips each saved value, so every account keeps its uploaded sign', () => {
    const store = useInMemoryGmStorage({
      [KEY]: JSON.stringify([
        { rogersbankAccount: { id: 'created' }, monarchAccount: { newlyCreated: true }, invertBalance: true },
        { rogersbankAccount: { id: 'mapped' }, monarchAccount: { id: 'm-2' }, invertBalance: false },
      ]),
    });

    expect(migrateRogersBankBalanceSign()).toBe(2);
    expect(stored(store).map((account) => account.invertBalance)).toEqual([false, true]);
    expect(marker(store)).toBe('standard');
  });

  test('derives a value older versions never saved before flipping it', () => {
    const store = useInMemoryGmStorage({
      [KEY]: JSON.stringify([
        { rogersbankAccount: { id: 'a' }, monarchAccount: { id: 'm-1', newlyCreated: true } },
        { rogersbankAccount: { id: 'b' }, monarchAccount: { id: 'm-2' } },
        { rogersbankAccount: { id: 'c' }, monarchAccount: null },
      ]),
    });

    expect(migrateRogersBankBalanceSign()).toBe(3);
    expect(stored(store).map((account) => account.invertBalance)).toEqual([false, true, true]);
  });

  test('runs only once', () => {
    const store = useInMemoryGmStorage({
      [KEY]: JSON.stringify([{ rogersbankAccount: { id: 'a' }, invertBalance: true }]),
    });

    migrateRogersBankBalanceSign();
    expect(migrateRogersBankBalanceSign()).toBe(0);
    expect(stored(store)[0].invertBalance).toBe(false);
  });

  test('saves the marker without accounts, so accounts mapped later are never flipped', () => {
    const store = useInMemoryGmStorage();

    expect(migrateRogersBankBalanceSign()).toBe(0);
    expect(store.has(KEY)).toBe(false);
    expect(marker(store)).toBe('standard');

    store.set(KEY, JSON.stringify([{ rogersbankAccount: { id: 'new' }, invertBalance: false }]));
    expect(migrateRogersBankBalanceSign()).toBe(0);
    expect(stored(store)[0].invertBalance).toBe(false);
  });

  test('keeps the other settings in the Rogers Bank config', () => {
    const store = useInMemoryGmStorage({ rogersbank_config: JSON.stringify({ settings: { lookbackDays: 7 } }) });

    migrateRogersBankBalanceSign();

    expect(JSON.parse(store.get('rogersbank_config')).settings).toEqual({
      lookbackDays: 7,
      balanceSignConvention: 'standard',
    });
  });

  test('skips entries that are not accounts', () => {
    const store = useInMemoryGmStorage({ [KEY]: JSON.stringify([null, { rogersbankAccount: { id: 'a' } }]) });

    expect(migrateRogersBankBalanceSign()).toBe(1);
    expect(stored(store)).toEqual([null, { rogersbankAccount: { id: 'a' }, invertBalance: true }]);
  });

  test.each([
    ['not JSON', '{oops'],
    ['not a list', JSON.stringify({ rogersbankAccount: { id: 'a' } })],
  ])('leaves a list that is %s untouched and unmarked, to retry later', (_label, raw) => {
    const store = useInMemoryGmStorage({ [KEY]: raw });

    expect(migrateRogersBankBalanceSign()).toBe(0);
    expect(store.get(KEY)).toBe(raw);
    expect(marker(store)).toBeUndefined();
  });

  test('runs at startup', () => {
    const store = useInMemoryGmStorage({
      [KEY]: JSON.stringify([{ rogersbankAccount: { id: 'a' }, invertBalance: false }]),
    });

    migrateAllLegacyStorage();

    expect(stored(store)[0].invertBalance).toBe(true);
  });
});
