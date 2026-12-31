/**
 * What a sync asks each bank, and what it sends to Monarch and to Fistful.
 *
 * Every bank is synced for the first time, and again four days later, when what
 * was pending has settled and Fistful asks for a month more than Monarch needs.
 * The records are what is compared: `records/{bank}.monarch.txt` has the rows
 * and their ids. A change there can upload transactions twice.
 */
import { webcrypto } from 'node:crypto';
import { CompressionStream } from 'node:stream/web';
import { clearRegistry } from '../../../src/core/integrationRegistry';
import { AVAILABLE_INTEGRATIONS } from '../../../src/integrations';
import { syncAccountsTogether } from '../../../src/services/common/multiAccountSync';
import { showProgressDialog } from '../../../src/ui/components/progressDialog';
import { ALREADY_ASKED, BANKS } from './banks';
import { findRepeats, toText } from './records';
import { setUpWorld } from './world';

vi.mock('../../../src/api/monarch');
vi.mock('../../../src/ui/toast', () => ({ default: { show: vi.fn() } }));
vi.mock('../../../src/api/fistful', async (importOriginal) => ({
  ...(await importOriginal()),
  sendSyncOutcome: vi.fn(),
}));
vi.mock('../../../src/ui/components/fistfulOffer', () => ({
  offerFistfulBeforeFirstSync: vi.fn(),
  showFistfulDuringSync: vi.fn(async () => {}),
}));
vi.mock('../../../src/ui/components/setupCopy', () => ({
  offerSetupCopyBeforeSync: vi.fn(),
  openSetupBeforeSync: vi.fn(async () => true),
  saveSetupAfterSync: vi.fn(async () => {}),
}));
vi.mock('../../../src/ui/components/migrationDialog', () => ({ offerMigrationBeforeSync: vi.fn() }));
vi.mock('../../../src/ui/components/busyOverlay', () => ({ showBusyOverlay: () => ({ close: vi.fn() }) }));
vi.mock('../../../src/ui/components/datePicker', () => ({
  showDatePickerWithOptionsPromise: vi.fn(async () => ({ date: '2026-01-15', reconstructBalance: true })),
}));
vi.mock('../../../src/ui/components/categorySelector', () => ({
  showManualTransactionCategorization: vi.fn(async (_tx, done) =>
    done({ merchant: 'Picked', category: { name: 'Shopping' } }),
  ),
  showMonarchCategorySelector: vi.fn(async (_name, done) => done({ name: 'Shopping', assignmentType: 'once' })),
}));
vi.mock('../../../src/ui/components/cardholderSelector', () => ({ showCardholderSelector: vi.fn(async () => null) }));
vi.mock('../../../src/ui/components/securitySelector', () => ({
  showMonarchSecuritySelector: vi.fn(async (position, done) => {
    const { symbol } = position.security;
    done({ id: `ms-${symbol}`, name: symbol });
  }),
}));
vi.mock('../../../src/ui/components/progressDialog', () => ({ showProgressDialog: vi.fn() }));

const DAYS = [
  { index: 0, now: '2026-03-06T20:00:00Z' },
  { index: 1, now: '2026-03-10T20:00:00Z', fetchFrom: '2026-02' },
];

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('CompressionStream', CompressionStream);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(DAYS[0].now) });
});
afterEach(() => {
  clearRegistry();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** @returns the last state of every step */
function watchDialog(world) {
  const steps = {};
  showProgressDialog.mockImplementation(() => {
    world.startSync();
    return createDialog(steps);
  });
  return steps;
}

const createDialog = (steps) => ({
  addCorner: vi.fn(),
  initSteps: vi.fn(),
  updateStepStatus: (_id, step, status, message) => {
    steps[step] = [status, message].filter(Boolean).join(': ');
  },
  updateProgress: vi.fn(),
  updateBalanceChange: vi.fn(),
  onCancel: vi.fn(),
  isCancelled: () => false,
  hideCancel: vi.fn(),
  showSummary: vi.fn(),
});

async function syncOn(day, world, { manifest, syncHooks, source }, accountId) {
  world.startDay(day);
  const accounts = await world.api.getAccountsSummary();
  // Listing the accounts comes before the sync
  world.take();
  const steps = watchDialog(world);
  const result = await syncAccountsTogether({
    integrationId: manifest.id,
    manifest,
    hooks: syncHooks,
    source,
    api: world.api,
    accounts: accounts
      .filter((account) => account.accountId === accountId)
      .map((account) => ({ account, accountDisplayName: account.displayName })),
  });
  return { result, steps, ...world.take(), lastSyncDate: world.stored().lastSyncDate };
}

const modules = Object.fromEntries(AVAILABLE_INTEGRATIONS.map((module) => [module.manifest.id, module]));

it('has a made-up version of every bank', () => {
  expect([...new Set(Object.values(BANKS).map(({ id }) => id))].sort()).toEqual(Object.keys(modules).sort());
});

async function syncTwice(bank, options) {
  const module = modules[bank.id];
  const world = setUpWorld(bank, module, options);
  const syncs = [];
  for (const day of DAYS) syncs.push(await syncOn(day, world, module, bank.accountId));
  return syncs;
}

it.each(Object.keys(BANKS))('%s: two syncs', async (name) => {
  const syncs = await syncTwice(BANKS[name]);

  // Every step has to work, or the records would hold less than they seem to
  expect(syncs.map(({ result }) => [result.success, result.failed])).toEqual([
    [1, 0],
    [1, 0],
  ]);
  syncs.forEach(({ steps }) => {
    expect(Object.values(steps).filter((step) => step.startsWith('error'))).toEqual([]);
  });
  const text = toText(syncs);
  await expect(text.monarch).toMatchFileSnapshot(`./records/${name}.monarch.txt`);
  await expect(text.fistful).toMatchFileSnapshot(`./records/${name}.fistful.txt`);
  await expect(text.bank).toMatchFileSnapshot(`./records/${name}.bank.txt`);

  // A sync asks a bank once for each thing, whoever gets it
  expect(syncs.map(({ bank: requests }) => findRepeats(requests))).toEqual(ALREADY_ASKED[name] ?? [[], []]);
});

it.each(Object.keys(BANKS))('%s: Monarch gets the same without Fistful', async (name) => {
  const syncs = await syncTwice(BANKS[name], { sendsToFistful: false });
  expect(syncs.map(({ fistful }) => fistful)).toEqual([null, null]);
  await expect(toText(syncs).monarch).toMatchFileSnapshot(`./records/${name}.monarch.txt`);
});

const withSource = Object.keys(BANKS).filter((name) => modules[BANKS[name].id].source);

it.each(withSource)('%s: rows cut from a longer load are those of a load from that day', async (name) => {
  const bank = BANKS[name];
  const world = setUpWorld(bank, modules[bank.id]);
  world.startDay(DAYS[1]);
  const { accountId, displayName, ...known } = (await world.api.getAccountsSummary()).find(
    (account) => account.accountId === bank.accountId,
  );
  const load = (from) =>
    modules[bank.id].source
      .open(world.api, { accountId, displayName, known })
      .load(from, { onProgress: () => {}, signal: new AbortController().signal });
  const all = await load('2026-01-01');
  for (const day of ['2026-02-27', '2026-03-01']) {
    const some = await load(day);
    const rows = await some.rows(day);
    expect(await all.rows(day)).toEqual(rows);
    expect((await all.rows('2026-01-01')).settled.length).toBeGreaterThan(rows.settled.length);
  }
  expect(await all.toFacts('2026-03-01')).toEqual(await (await load('2026-03-01')).toFacts('2026-03-01'));
});
