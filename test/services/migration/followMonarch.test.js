import { webcrypto } from 'node:crypto';
import { CompressionStream } from 'node:stream/web';
import { callMonarchGraphQL } from '../../../src/api/monarch';
import {
  getMigrated,
  getUploadKeys,
  storeMigrated,
  storeUploadKeys,
} from '../../../src/services/fistfulUploads/uploadKeys';
import { isFollowed, sendChangedAccounts, sendMonarchSide } from '../../../src/services/migration/followMonarch';
import { createFakeFistful } from '../../helpers/fakeFistful';
import { createFakeMonarch, monarchAccount, monarchRow } from '../../helpers/monarchHistory';
import { openSent, UPLOAD_KEYS } from '../../helpers/uploadKeys';

vi.mock('../../../src/api/monarch', () => ({ callMonarchGraphQL: vi.fn() }));

const pendingTag = { id: 'p', name: 'Pending', color: null };
const trips = { id: 't', name: 'Trips', color: null };
const food = { id: 'c1', name: 'Restaurants', icon: null, group: { name: 'Food', type: 'expense' } };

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
    await sendMonarchSide(getUploadKeys(), 'm1');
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
    await sendMonarchSide(getUploadKeys(), 'm1');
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
    await sendMonarchSide(getUploadKeys(), 'm1');
    expect(new Set(openRows().map(({ id }) => id)).size).toBe(130);
    expect(finishStep().report).toBeDefined();
  });

  it('leaves alone what is gone from Monarch, or only copied in part', async () => {
    use(monarchAccount());
    await sendMonarchSide(getUploadKeys(), 'gone');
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
    expect(finishStep()).toMatchObject({ complete: false, rows: 0 });
    // Nobody else sends this one's balance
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
