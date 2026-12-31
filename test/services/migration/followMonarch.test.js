import { webcrypto } from 'node:crypto';
import { CompressionStream } from 'node:stream/web';
import monarchApi, { callMonarchGraphQL } from '../../../src/api/monarch';
import { registerIntegration } from '../../../src/core/integrationRegistry';
import { manifest as questrade } from '../../../src/integrations/questrade';
import {
  getMigrated,
  isFollowed,
  storeMigrated,
  storeUploadKeys,
} from '../../../src/services/fistfulUploads/uploadKeys';
import { sendChangedAccounts } from '../../../src/services/migration/followMonarch';
import { openMonarchAccount } from '../../../src/services/migration/monarchSource';
import { fistfulSink } from '../../../src/sinks/fistful/accountSink';
import { createFakeFistful } from '../../helpers/fakeFistful';
import { createFakeMonarch, monarchAccount, monarchRow } from '../../helpers/monarchHistory';
import { openSent, UPLOAD_KEYS } from '../../helpers/uploadKeys';

vi.mock('../../../src/api/monarch', () => ({ default: { getHoldings: vi.fn() }, callMonarchGraphQL: vi.fn() }));

const pendingTag = { id: 'p', name: 'Pending', color: null };
const trips = { id: 't', name: 'Trips', color: null };
const food = { id: 'c1', name: 'Restaurants', icon: null, group: { name: 'Food', type: 'expense' } };

/** What a sync does with an account at Monarch, once it is over there */
async function sendMonarchSide(id) {
  const account = await openMonarchAccount(id);
  if (!account) return;
  const { from, send } = await fistfulSink.open(await account.describe(), id);
  await send(await (await account.load(from)).toFacts(from));
}

describe('following Monarch', () => {
  let fistful;
  let monarch;

  function use(...accounts) {
    monarch = createFakeMonarch(accounts);
    callMonarchGraphQL.mockImplementation(monarch.answer);
  }
  const finished = (id) => storeMigrated(id, { household: 'house', total: 1, copied: 1, finished: '2026-03-10' });
  const openRows = () => {
    const { tag } = fistful.sent[0].account;
    return fistful.sent.flatMap((step) =>
      (step.transactions ?? []).map((row) => openSent(step.envelope, row.lock, `transaction|${tag}|${row.tag}`)),
    );
  };
  const openAccounts = () =>
    fistful.sent
      .filter(({ account }) => account)
      .map(({ envelope, account }) => openSent(envelope, account.lock, `account|${account.tag}`));
  const openBalances = () => {
    const { tag } = fistful.sent[0].account;
    return fistful.sent.flatMap((step) =>
      (step.snapshots ?? []).map((one) => openSent(step.envelope, one.lock, `snapshot|${tag}|${one.tag}`)),
    );
  };
  const finishStep = () => fistful.sent.find(({ step }) => step === 'finish');

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-03-15T12:00:00'), shouldAdvanceTime: true });
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('CompressionStream', CompressionStream);
    fistful = createFakeFistful();
    fistful.use({});
    storeUploadKeys(UPLOAD_KEYS);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('sends categories, tags and notes, from the month that Fistful asks for', async () => {
    fistful.state.fetchFrom = '2026-02';
    const row = monarchRow('a', { category: food, notes: 'With Sam', tags: [trips] });
    use(monarchAccount({ rows: [row, monarchRow('old', { date: '2026-01-31' })] }));
    await sendMonarchSide('m1');
    const rows = openRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].carried).toMatchObject({
      category: { id: 'c1', name: 'Restaurants' },
      notes: 'With Sam',
      tags: [{ id: 't', name: 'Trips' }],
    });
    expect(finishStep()).toMatchObject({ from: '2026-02', complete: true, rows: 1, openTags: [] });
  });

  it('knows what is pending by its tag, and never shows the tag', async () => {
    use(
      monarchAccount({
        rows: [
          monarchRow('waits', { tags: [pendingTag, trips] }),
          monarchRow('forgotten', { tags: [pendingTag], date: '2025-12-01' }),
          monarchRow('posted'),
        ],
      }),
    );
    fistful.state.fetchFrom = '2025-12';
    await sendMonarchSide('m1');
    const rows = Object.fromEntries(openRows().map(({ id, status, carried }) => [id, [status, carried.tags]]));
    expect(rows).toEqual({
      waits: ['pending', [{ id: 't', name: 'Trips' }]],
      forgotten: ['posted', undefined],
      posted: ['posted', undefined],
    });
    expect(finishStep().openTags).toHaveLength(1);
  });

  it('reads every page, and tells what it could not read', async () => {
    const rows = Array.from({ length: 130 }, (_, index) => monarchRow(`t${index}`, { date: '2026-03-04' }));
    use(monarchAccount({ rows: [...rows, monarchRow('odd', { amount: null })] }));
    await sendMonarchSide('m1');
    expect(new Set(openRows().map(({ id }) => id)).size).toBe(130);
    expect(finishStep().report).toBeDefined();
  });

  it('leaves alone what is gone from Monarch, or only copied in part', async () => {
    use(monarchAccount());
    await sendMonarchSide('gone');
    expect(fistful.sent).toHaveLength(0);
    storeMigrated('m1', { household: 'house', total: 9, copied: 1 });
    expect([isFollowed('m1'), isFollowed('new')]).toEqual([false, true]);
    finished('m1');
    expect(isFollowed('m1')).toBe(true);
  });

  it('sends an account again once it was closed, hidden or left out of the net worth', async () => {
    const account = monarchAccount({ type: { name: 'loan' }, subtype: { name: 'auto' }, signedBalance: -900 });
    use(account, monarchAccount({ id: 'other' }));
    finished('m1');
    expect(await sendChangedAccounts()).toBe(true);
    expect(openAccounts()).toEqual([expect.objectContaining({ type: 'loan', name: 'Everyday' })]);
    // Nobody else sends this one's transactions and balance
    expect(finishStep()).toMatchObject({ from: '2026-02', complete: true, rows: 0 });
    expect(fistful.sent.filter(({ snapshots }) => snapshots)).toHaveLength(1);
    expect(getMigrated().get('m1')).toMatchObject({ finished: '2026-03-10', facts: expect.any(String) });

    fistful.sent.length = 0;
    expect(await sendChangedAccounts()).toBe(false);
    expect(fistful.sent).toHaveLength(0);

    use({ ...account, deactivatedAt: '2026-03-14T08:00:00+00:00', isHidden: true, includeInNetWorth: false });
    expect(await sendChangedAccounts()).toBe(true);
    expect(openAccounts()).toEqual([
      expect.objectContaining({ closed: '2026-03-14', hidden: true, notInTotals: true }),
    ]);
  });

  it('brings the new transactions of the accounts that only Monarch has', async () => {
    const bought = monarchRow('a', { date: '2026-03-12', category: food, tags: [pendingTag] });
    const first = monarchAccount({ rows: [bought, monarchRow('old', { date: '2026-01-20' })] });
    const second = monarchAccount({ id: 'm2', displayName: 'Savings', rows: [monarchRow('b')] });
    use(first, second, monarchAccount({ id: 'other', rows: [monarchRow('c')] }));
    finished('m1');
    finished('m2');
    expect(await sendChangedAccounts()).toBe(true);
    const ids = openAccounts().map(({ name }) => name);
    expect(ids.sort()).toEqual(['Everyday', 'Savings']);
    expect(fistful.sent.filter(({ step }) => step === 'finish').map(({ rows }) => rows)).toEqual([1, 1]);
    // Both with one request, and what was not migrated is not read
    const reads = monarch.calls.filter(({ filters }) => filters);
    expect(reads.map(({ filters }) => [filters.accounts, filters.startDate])).toEqual([[['m1', 'm2'], '2026-02-01']]);
    expect(getMigrated().get('m1').followed).toBe('2026-03-15');

    // It settles, and nothing is new in the other one
    fistful.sent.length = 0;
    first.rows[0] = { ...bought, tags: [], amount: -14 };
    expect(await sendChangedAccounts()).toBe(true);
    expect(openRows()).toEqual([expect.objectContaining({ id: 'a', status: 'posted' })]);
    expect(openAccounts().map(({ name }) => name)).toEqual(['Everyday']);

    fistful.sent.length = 0;
    expect(await sendChangedAccounts()).toBe(false);
    expect(fistful.sent).toHaveLength(0);
  });

  it('sends what an investment account holds, as well', async () => {
    monarchApi.getHoldings.mockResolvedValue({
      aggregateHoldings: {
        edges: [
          { node: { quantity: 2, totalValue: 9, security: { id: 's', name: 'Foo', type: 'equity', ticker: 'FOO' } } },
        ],
      },
    });
    use(monarchAccount({ type: { name: 'brokerage' }, subtype: { name: 'tfsa' } }));
    finished('m1');
    expect(await sendChangedAccounts()).toBe(true);
    const holdings = openBalances().filter(({ what }) => what === 'holdings');
    expect(holdings).toEqual([
      { what: 'holdings', date: '2026-03-15', positions: [expect.objectContaining({ quantity: '2' })] },
    ]);

    fistful.sent.length = 0;
    expect(await sendChangedAccounts()).toBe(false);
  });

  it('tries again with the next sync when the holdings could not be read', async () => {
    monarchApi.getHoldings.mockRejectedValue(new Error('down'));
    use(monarchAccount({ type: { name: 'brokerage' }, subtype: { name: 'tfsa' } }));
    finished('m1');
    expect(await sendChangedAccounts()).toBe(true);
    expect(openAccounts()).toHaveLength(1);
    monarchApi.getHoldings.mockResolvedValue({ aggregateHoldings: { edges: [] } });
    expect(await sendChangedAccounts()).toBe(true);
    // Monarch answered that there are none
    expect(await sendChangedAccounts()).toBe(false);
  });

  it('sends the balance of today, which the history of balances does not have yet', async () => {
    const days = [
      { date: '2026-01-31', signedBalance: 1 },
      { date: '2026-03-14', signedBalance: 2 },
      { date: '2026-03-15', signedBalance: 3 },
    ];
    use(monarchAccount({ signedBalance: -900, days }));
    finished('m1');
    expect(await sendChangedAccounts()).toBe(true);
    expect(openBalances()).toMatchObject([{ period: '2026-03' }]);
    expect(openBalances()[0].points).toEqual([
      { date: '2026-03-14', amount: '2' },
      { date: '2026-03-15', amount: '-900' },
    ]);

    // Without the history it is only that day, because a month would replace the whole one in Fistful
    fistful.sent.length = 0;
    use(monarchAccount({ signedBalance: -950 }));
    expect(await sendChangedAccounts()).toBe(true);
    expect(openBalances()).toMatchObject([{ period: '2026-03-15', points: [{ amount: '-950' }] }]);
  });

  it('goes back to the last sync after months without one, or to what is still open', async () => {
    use(monarchAccount({ rows: [monarchRow('a', { date: '2025-11-03' }), monarchRow('b', { date: '2025-09-30' })] }));
    storeMigrated('m1', { household: 'house', total: 1, copied: 1, finished: '2025-01-10', followed: '2025-11-20' });
    expect(await sendChangedAccounts()).toBe(true);
    expect(openRows().map(({ id }) => id)).toEqual(['a']);

    fistful.sent.length = 0;
    storeMigrated('m1', { household: 'house', total: 1, copied: 1, finished: '2025-01-10', followed: '2025-11-20' });
    fistful.state.fetchFrom = '2025-09';
    expect(await sendChangedAccounts()).toBe(true);
    expect(
      openRows()
        .map(({ id }) => id)
        .sort(),
    ).toEqual(['a', 'b']);
  });

  it('reads no further back because one account is quiet', async () => {
    const card = monarchAccount({ id: 'm2', displayName: 'Card', rows: [monarchRow('a')] });
    use(monarchAccount({ displayName: 'Closed', deactivatedAt: '2026-01-05' }), card);
    finished('m1');
    finished('m2');
    expect(await sendChangedAccounts()).toBe(true);
    for (const [day, row] of [
      ['2026-06-20', 'b'],
      ['2026-10-20', 'c'],
    ]) {
      vi.setSystemTime(new Date(`${day}T12:00:00`));
      card.rows.push(monarchRow(row, { date: day }));
      fistful.sent.length = 0;
      expect(await sendChangedAccounts()).toBe(true);
      expect(openAccounts().map(({ name }) => name)).toEqual(['Card']);
    }
    const reads = monarch.calls.filter(({ filters }) => filters).map(({ filters }) => filters.startDate);
    expect(reads).toEqual(['2026-02-01', '2026-03-01', '2026-06-01']);
  });

  it('sends only what describes an account that this script syncs', async () => {
    registerIntegration({ manifest: questrade });
    const map = (more) =>
      GM_setValue(
        questrade.storageKeys.accountsList,
        JSON.stringify([{ [questrade.accountKeyName]: { id: 'q' }, monarchAccount: { id: 'm1' }, ...more }]),
      );
    map({});
    use(monarchAccount({ rows: [monarchRow('a')] }));
    finished('m1');
    expect(await sendChangedAccounts()).toBe(true);
    expect(finishStep()).toMatchObject({ complete: false, rows: 0 });
    expect(monarch.calls.filter(({ filters }) => filters)).toHaveLength(0);
    expect(fistful.sent.filter(({ snapshots }) => snapshots)).toHaveLength(0);

    // Monarch connects it by itself now, so the user turned its sync off here
    map({ syncEnabled: false });
    fistful.sent.length = 0;
    expect(await sendChangedAccounts()).toBe(true);
    expect(openRows().map(({ id }) => id)).toEqual(['a']);
    expect(openAccounts()).toEqual([expect.objectContaining({ name: 'Everyday' })]);
  });

  it('asks Monarch nothing when nothing was migrated or sending is off', async () => {
    use(monarchAccount());
    expect(await sendChangedAccounts()).toBe(false);
    finished('m1');
    storeUploadKeys(null);
    expect(await sendChangedAccounts()).toBe(false);
    expect(monarch.calls).toHaveLength(0);
  });

  it('goes on with the others when Fistful refuses one', async () => {
    use(monarchAccount(), monarchAccount({ id: 'm2', displayName: 'Savings' }));
    finished('m1');
    finished('m2');
    // The first request looks at it twice
    let looks = 0;
    Object.defineProperty(fistful.state, 'refuses', {
      get() {
        looks += 1;
        return looks <= 2 ? [400, { type: 'invalid_request' }] : undefined;
      },
    });
    expect(await sendChangedAccounts()).toBe(true);
    expect([...getMigrated().values()].filter(({ facts }) => facts)).toHaveLength(1);
  });

  it('tries again with the next sync when Monarch does not answer', async () => {
    use(monarchAccount());
    finished('m1');
    monarch.state.isDown = true;
    expect(await sendChangedAccounts()).toBe(false);
    expect(getMigrated().get('m1').facts).toBeUndefined();
  });
});
