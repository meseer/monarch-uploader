import { webcrypto } from 'node:crypto';
import { CompressionStream } from 'node:stream/web';
import { callMonarchGraphQL } from '../../../src/api/monarch';
import { registerIntegration } from '../../../src/core/integrationRegistry';
import { holdAccount } from '../../../src/services/common/accountHolder';
import { openMonarchAccount } from '../../../src/services/migration/monarchSource';
import { fistfulSink } from '../../../src/sinks/fistful/accountSink';
import {
  answerMigration,
  getFirstMonth,
  getMigrated,
  isFollowed,
  isMigrationAnswered,
  storeMigrated,
  storeUploadKeys,
} from '../../../src/services/fistfulUploads/uploadKeys';
import {
  forgetGone,
  getProgress,
  getUnfinished,
  migrate,
  queueMigration,
} from '../../../src/services/migration/migrate';
import { listMonarchAccounts } from '../../../src/services/migration/monarchAccounts';
import { manifest as questrade } from '../../../src/integrations/questrade';
import { createFakeFistful } from '../../helpers/fakeFistful';
import { createFakeMonarch, monarchAccount, monarchRow } from '../../helpers/monarchHistory';
import { openSent, UPLOAD_KEYS } from '../../helpers/uploadKeys';

vi.mock('../../../src/api/monarch', () => ({ callMonarchGraphQL: vi.fn() }));

const day = (index) => new Date(Date.UTC(2026, 2, 10) - Math.floor(index / 3) * 86_400_000).toISOString().slice(0, 10);
/** Three on each day */
const manyRows = (count) =>
  Array.from({ length: count }, (_, index) => monarchRow(`t${String(index).padStart(4, '0')}`, { date: day(index) }));

// Hundreds of rows are locked for real, which takes a slow computer more than 5 seconds
describe('migrating from Monarch', { timeout: 30_000 }, () => {
  let fistful;
  let monarch;
  const never = new AbortController().signal;
  const saved = vi.fn(async () => true);

  function use(...accounts) {
    monarch = createFakeMonarch(accounts);
    callMonarchGraphQL.mockImplementation(monarch.answer);
  }
  const start = async (signal = never, onProgress = () => {}) =>
    migrate(getProgress(await listMonarchAccounts()), signal, onProgress, saved);
  /** The rows that arrived, opened */
  function openRows() {
    const tag = fistful.sent[0].account.tag;
    return fistful.sent.flatMap((step) =>
      (step.transactions ?? []).map((row) => openSent(step.envelope, row.lock, `transaction|${tag}|${row.tag}`)),
    );
  }
  const finishes = () => fistful.sent.filter(({ step }) => step === 'finish');

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-03-15T12:00:00'), shouldAdvanceTime: true, advanceTimeDelta: 500 });
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('CompressionStream', CompressionStream);
    fistful = createFakeFistful();
    fistful.use({});
    storeUploadKeys(UPLOAD_KEYS);
    saved.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('lists every account that has transactions, and which ones will get no new ones', async () => {
    registerIntegration({ manifest: questrade });
    GM_setValue(
      questrade.storageKeys.accountsList,
      JSON.stringify([
        { [questrade.accountKeyName]: { id: 'q', currency: 'USD' }, monarchAccount: { id: 'm2' } },
        { [questrade.accountKeyName]: { id: 'r' }, monarchAccount: null },
      ]),
    );
    const rows = [monarchRow('a')];
    use(
      monarchAccount({ rows }),
      monarchAccount({ id: 'm2', displayName: 'TFSA', mask: null, type: { name: 'brokerage' }, subtype: null, rows }),
      monarchAccount({ id: 'm3', displayName: 'House' }),
      monarchAccount({
        id: 'm4',
        displayName: 'Card USD',
        deactivatedAt: '2025-01-01',
        type: { name: 'credit' },
        institution: null,
        rows,
      }),
      monarchAccount({ id: 'm5', type: { name: 'loan' }, subtype: { name: 'line_of_credit' }, rows }),
      monarchAccount({ id: 'm6', type: { name: 'depository' }, subtype: { name: 'savings' }, rows }),
      monarchAccount({ id: 'm7', type: null, signedBalance: null, rows }),
      monarchAccount({ id: 'm8', type: { name: 'loan' }, subtype: { name: 'auto' }, hideFromList: true, rows }),
      monarchAccount({ id: 'm9', type: { name: 'other_liability' }, subtype: null, includeInNetWorth: false, rows }),
    );
    const accounts = await listMonarchAccounts();
    expect(accounts.map(({ id, institution, type, currency }) => [id, institution, type, currency])).toEqual([
      ['m1', 'Tangerine', 'chequing', 'CAD'],
      ['m2', 'Questrade', 'investment', 'USD'],
      ['m4', 'Manual accounts', 'credit_card', 'USD'],
      ['m5', 'Tangerine', 'line_of_credit', 'CAD'],
      ['m6', 'Tangerine', 'savings', 'CAD'],
      ['m7', 'Tangerine', 'other', 'CAD'],
      ['m8', 'Tangerine', 'loan', 'CAD'],
      ['m9', 'Tangerine', 'loan', 'CAD'],
    ]);
    expect(accounts[0]).toMatchObject({ last4: '6612', transactions: 1, isOnlyInMonarch: true, isHidden: false });
    expect(accounts[0]).not.toHaveProperty('closed');
    expect(accounts[1]).toMatchObject({ isOnlyInMonarch: false });
    expect(accounts[2].closed).toBe('2025-01-01');
    expect(accounts.slice(-2).map(({ isHidden, isInNetWorth }) => [isHidden, isInNetWorth])).toEqual([
      [true, true],
      [false, false],
    ]);
  });

  it('copies every transaction once, however many pages they fill', async () => {
    use(monarchAccount({ rows: manyRows(250), days: [{ date: '2026-02-28', signedBalance: -3 }] }));
    const seen = [];
    const progress = getProgress(await listMonarchAccounts());
    expect(await migrate(progress, never, () => seen.push(progress[0].copied), saved)).toBe('done');
    const ids = openRows().map(({ id }) => id);
    expect(ids).toHaveLength(250);
    expect(new Set(ids).size).toBe(250);
    expect(seen.at(0)).toBe(100);
    expect(seen.at(-1)).toBe(250);
    expect(finishes()).toEqual([expect.objectContaining({ from: day(249).slice(0, 7), complete: true, rows: 250 })]);
    const { envelope, account } = fistful.sent[0];
    expect(openSent(envelope, account.lock, `account|${account.tag}`)).toEqual({
      institution: 'monarch',
      name: 'Everyday',
      heldAt: 'Tangerine',
      type: 'chequing',
      currency: 'CAD',
      last4: '6612',
    });
    expect(getMigrated().get('m1')).toEqual({ household: 'house', total: 250, copied: 250, finished: '2026-03-15' });
    expect(saved).toHaveBeenCalled();
  });

  it('stops after a page, and goes on there without leaving anything out', async () => {
    const files = { attachments: [{ id: 'f' }] };
    const rows = manyRows(250);
    Object.assign(rows[0], files);
    use(monarchAccount({ rows }));
    const pause = new AbortController();
    expect(await start(pause.signal, () => pause.abort())).toBe('paused');
    expect(getMigrated().get('m1')).toMatchObject({
      // What it stopped at comes again
      copied: 99,
      total: 250,
      started: '2026-03-15',
      until: day(99),
      attachments: 1,
    });
    const accounts = await listMonarchAccounts();
    expect(getProgress(accounts)[0]).toMatchObject({ copied: 99, isFinished: false });

    // Five days later, there is one from long ago, one from the day it started, and a new one
    vi.setSystemTime(new Date('2026-03-20T12:00:00'));
    rows.push(monarchRow('old', { date: '2020-01-01' }), monarchRow('same', { date: '2026-03-15' }));
    rows.push(monarchRow('new', { date: '2026-03-18', ...files }));
    expect(await start()).toBe('done');
    const ids = new Set(openRowsOfAll());
    expect(ids.size).toBe(253);
    expect(['old', 'same', 'new'].every((id) => ids.has(id))).toBe(true);
    expect(getMigrated().get('m1')).toMatchObject({ finished: '2026-03-20', attachments: 2 });
    expect(finishes()[0].complete).toBe(false);
    expect(getProgress(accounts)[0].isFinished).toBe(true);
    monarch.calls.length = 0;
    expect(await start()).toBe('done');
    expect(monarch.calls.some(({ operation }) => operation === 'Common_GetHistoryPage')).toBe(false);
  });

  it('keeps its place when it stops again before everything new is copied', async () => {
    const rows = manyRows(250);
    use(monarchAccount({ rows }));
    const pauseAtOnce = async () => {
      const pause = new AbortController();
      return start(pause.signal, () => pause.abort());
    };
    expect(await pauseAtOnce()).toBe('paused');
    const place = getMigrated().get('m1');
    vi.setSystemTime(new Date('2026-04-20T12:00:00'));
    rows.push(...Array.from({ length: 150 }, (_, index) => monarchRow(`n${index}`, { date: '2026-04-10' })));
    expect(await pauseAtOnce()).toBe('paused');
    expect(getMigrated().get('m1')).toEqual(place);
    expect(await start()).toBe('done');
    expect(new Set(openRowsOfAll()).size).toBe(400);
    expect(getMigrated().get('m1')).toMatchObject({ copied: 400, finished: '2026-04-20' });
  });

  it('copies everything once more when asked, and follows Monarch meanwhile', async () => {
    const rows = manyRows(250);
    use(monarchAccount({ rows }));
    expect(await start()).toBe('done');
    const first = openRows();
    storeMigrated('m1', { ...getMigrated().get('m1'), facts: 'as it was', followed: '2026-03-15', attachments: 1 });

    vi.setSystemTime(new Date('2026-04-20T12:00:00'));
    rows[240] = { ...rows[240], notes: 'An old one, changed since' };
    const accounts = await listMonarchAccounts();
    queueMigration(accounts, 'house');
    const last = { finished: '2026-03-15', facts: 'as it was', followed: '2026-03-15', again: true };
    expect(getMigrated().get('m1')).toEqual({ household: 'house', total: 250, copied: 0, ...last });
    expect(isFollowed('m1')).toBe(true);
    expect([...getUnfinished().keys()]).toEqual(['m1']);
    fistful.sent.length = 0;
    const pause = new AbortController();
    expect(await start(pause.signal, () => pause.abort())).toBe('paused');
    expect(getMigrated().get('m1')).toMatchObject({ copied: 99, until: day(99), ...last });
    // Going on is not starting over
    queueMigration(accounts, 'house');
    expect(getMigrated().get('m1').copied).toBe(99);
    expect(await start()).toBe('done');
    expect(getMigrated().get('m1')).toEqual({ household: 'house', total: 250, copied: 250, finished: '2026-04-20' });
    const again = new Map(openRows().map((row) => [row.id, row]));
    expect(again.size).toBe(250);
    expect(first.filter((row) => JSON.stringify(row) !== JSON.stringify(again.get(row.id)))).toHaveLength(1);
    expect(again.get(rows[240].id).carried.notes).toBe('An old one, changed since');
  });

  it('keeps what was copied of an account that is gone from Monarch before it was copied again', () => {
    const last = { finished: '2026-03-01', facts: 'as it was', followed: '2026-03-02' };
    storeMigrated('gone', { household: 'house', total: 9, copied: 9, ...last });
    queueMigration([{ id: 'gone', transactions: 9 }], 'house');
    forgetGone([]);
    expect(getMigrated().get('gone')).toEqual({ household: 'house', total: 9, copied: 9, ...last });
  });

  it('sends a page in smaller parts when its notes are long', async () => {
    // What does not get shorter when it is packed
    const long = () => webcrypto.getRandomValues(Buffer.alloc(14_000)).toString('base64');
    use(monarchAccount({ rows: manyRows(60).map((row) => ({ ...row, notes: long() })) }));
    expect(await start()).toBe('done');
    const parts = fistful.sent.filter(({ transactions }) => transactions);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => JSON.stringify(part).length < 1_000_000)).toBe(true);
    expect(new Set(openRows().map(({ id }) => id)).size).toBe(60);
  });

  it('reports what it left out before it stops', async () => {
    use(monarchAccount({ rows: [monarchRow('odd', { amount: null, date: '2026-03-14' }), ...manyRows(250)] }));
    const pause = new AbortController();
    expect(await start(pause.signal, () => pause.abort())).toBe('paused');
    expect(finishes()).toHaveLength(1);
    expect(finishes()[0]).toMatchObject({
      complete: false,
      skippedFrom: expect.any(String),
      report: expect.anything(),
    });
  });

  function openRowsOfAll() {
    return fistful.sent.flatMap((step) => {
      const { tag } = fistful.sent[0].account;
      return (step.transactions ?? []).map(
        (row) => openSent(step.envelope, row.lock, `transaction|${tag}|${row.tag}`).id,
      );
    });
  }

  it('copies more than a page of the same day', async () => {
    use(monarchAccount({ rows: Array.from({ length: 230 }, (_, index) => monarchRow(`t${index}`)) }));
    expect(await start()).toBe('done');
    expect(new Set(openRows().map(({ id }) => id)).size).toBe(230);
  });

  it('says who did not answer, and keeps what is copied', async () => {
    use(monarchAccount({ rows: manyRows(250) }));
    const accounts = await listMonarchAccounts();
    monarch.state.failAfter = monarch.calls.length + 1;
    expect(await migrate(getProgress(accounts), never, () => {}, saved)).toBe('monarch');
    expect(getMigrated().get('m1')).toMatchObject({ copied: 99 });
    monarch.state.failAfter = Infinity;
    fistful.state.refuses = [400, { type: 'invalid_request' }];
    expect(await migrate(getProgress(accounts), never, () => {}, saved)).toBe('fistful');
    fistful.state.refuses = [403, { type: 'not_allowed' }];
    expect(await migrate(getProgress(accounts), never, () => {}, saved)).toBe('refused');
    storeUploadKeys(null);
    expect(await migrate(getProgress(accounts), never, () => {}, saved)).toBe('refused');
  });

  it('goes on without balances, and tells what it could not read', async () => {
    use(
      monarchAccount({
        rows: [monarchRow('a'), monarchRow('b', { amount: null }), monarchRow('c', { pending: true })],
      }),
    );
    expect(await start()).toBe('done');
    const [finish] = finishes();
    expect(finish.openTags).toHaveLength(1);
    expect(finish.skippedFrom).toBe('2026-03');
    expect(finish.report).toBeDefined();
    expect(fistful.sent.filter(({ snapshots }) => snapshots)).toHaveLength(1);
  });

  describe('what the institution sends afterwards', () => {
    const reader = {
      describe: async () => ({
        institution: 'mbna',
        number: '9',
        name: 'Card',
        type: 'credit_card',
        currency: 'CAD',
      }),
      load: vi.fn(async () => ({
        toFacts: async () => ({ from: '2026-03', complete: true, transactions: [], balances: [], skipped: [] }),
      })),
    };
    const send = async (monarchId) => {
      const steps = [];
      const holder = holdAccount(reader, [fistfulSink], monarchId, () => openMonarchAccount(monarchId));
      await holder.sendToSinks((_key, status) => steps.push(status));
      expect(steps).toEqual(['processing', 'success']);
    };

    it('continues the history, from the month before it was copied', async () => {
      use(monarchAccount({ rows: [monarchRow('a')] }));
      await start();
      const history = fistful.sent[0].account.tag;
      fistful.sent.length = 0;
      await send('m1');
      expect(reader.load).toHaveBeenLastCalledWith('2026-02-01', expect.anything());
      const { envelope, account } = fistful.sent[0];
      expect(openSent(envelope, account.lock, `account|${account.tag}`).continues).toBe(history);
    });

    it('starts with this month when nothing was migrated, with what Monarch has from then on', async () => {
      use(
        monarchAccount({
          rows: [monarchRow('new', { date: '2026-03-02' }), monarchRow('old', { date: '2026-02-27' })],
        }),
      );
      await send('m1');
      expect(reader.load).toHaveBeenLastCalledWith('2026-03-01', expect.anything());
      const [{ envelope, account }, ...steps] = fistful.sent;
      const side = steps.find((step) => step.account);
      expect(openSent(envelope, account.lock, `account|${account.tag}`).continues).toBe(side.account.tag);
      expect(steps.flatMap(({ transactions }) => transactions ?? [])).toHaveLength(1);
    });

    it('knows the month before January', () => {
      storeMigrated('m1', { household: 'house', total: 1, copied: 1, finished: '2026-01-31' });
      expect(getFirstMonth('m1')).toBe('2025-12');
      expect(getFirstMonth(undefined)).toBe('2026-03');
    });
  });

  it('remembers what was migrated while sending is off, but not for another household', () => {
    storeMigrated('m1', { household: 'house', total: 1, copied: 1, finished: '2026-01-31' });
    answerMigration();
    storeUploadKeys(null);
    expect(getMigrated().size).toBe(1);
    expect(isMigrationAnswered()).toBe(true);
    storeUploadKeys({ ...UPLOAD_KEYS, household: 'other' });
    expect(getMigrated().size).toBe(0);
  });
});
