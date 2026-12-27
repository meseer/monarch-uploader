import { webcrypto } from 'node:crypto';
import { CompressionStream } from 'node:stream/web';
import { sendAccount } from '../../../src/services/fistfulUploads/sendAccount';
import { createFakeFistful } from '../../helpers/fakeFistful';
import { openSent, UPLOAD_KEYS } from '../../helpers/uploadKeys';

const ACCOUNT = { institution: 'rogersbank', number: '9', name: 'Red', type: 'credit_card', currency: 'CAD' };
const row = (id, over = {}) => ({
  id,
  idFrom: 'bank',
  status: 'posted',
  date: '2026-03-02',
  kind: 'purchase',
  description: 'SECRET BAKERY',
  ...over,
});
const facts = (over = {}) => ({
  from: '2026-03',
  complete: true,
  transactions: [row('a')],
  balances: [],
  skipped: [],
  ...over,
});

describe('sending an account', () => {
  let fistful;

  beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('CompressionStream', CompressionStream);
    fistful = createFakeFistful();
    fistful.use({});
  });

  afterEach(() => vi.unstubAllGlobals());

  const send = (over) => sendAccount(UPLOAD_KEYS, ACCOUNT, async () => facts(over));
  const stepsOf = () => fistful.sent.map(({ step }) => step.replace(/^[0-9a-f-]{36}\/?/, '') || 'start');

  it('asks for the permission by itself, and sends the account, the rows and the end', async () => {
    const read = vi.fn(async () => facts());
    expect(await sendAccount(UPLOAD_KEYS, ACCOUNT, read)).toEqual({ added: 1, changed: 0 });
    expect(fistful.state.mayUpload).toBe('house');
    expect(stepsOf()).toEqual(['start', 'parts/1', 'finish']);
    expect(read).toHaveBeenCalledWith(undefined);
  });

  it('reads from the month that Fistful asks for', async () => {
    fistful.state.fetchFrom = '2026-02';
    const read = vi.fn(async () => facts());
    await sendAccount(UPLOAD_KEYS, ACCOUNT, read);
    expect(read).toHaveBeenCalledWith('2026-02');
  });

  it("locks everything, and only the user's own devices can open it", async () => {
    const raw = { any: 'record' };
    const balances = {
      what: 'balances',
      period: '2026-03',
      currency: 'CAD',
      points: [{ date: '2026-03-02', amount: '-5' }],
    };
    await send({ transactions: [row('a', { matchKeys: ['m', 'm'], raw })], balances: [balances] });
    expect(JSON.stringify(fistful.sent)).not.toMatch(/SECRET|BAKERY|Red|rogersbank/);

    const [start, rows, snapshots] = fistful.sent;
    const { envelope, account } = start;
    expect(envelope.generation).toBe(1);
    const { number: _number, ...shown } = ACCOUNT;
    expect(openSent(envelope, account.lock, `account|${account.tag}`)).toEqual(shown);
    const [{ tag, matchTags, month, status, lock, raw: record }] = rows.transactions;
    expect([month, status, matchTags.length]).toEqual(['2026-03', 'posted', 1]);
    expect(openSent(envelope, lock, `transaction|${account.tag}|${tag}`)).toEqual({ ...row('a'), matches: matchTags });
    expect(openSent(envelope, record, `raw|${account.tag}|${tag}`, true)).toEqual(raw);
    const [snapshot] = snapshots.snapshots;
    expect(openSent(envelope, snapshot.lock, `snapshot|${account.tag}|${snapshot.tag}`)).toEqual(balances);
    expect(() => openSent(envelope, lock, `transaction|${account.tag}|other`)).toThrow();
  });

  it('gives the same row the same code in every sync, and locks it anew', async () => {
    await send();
    await send();
    const [first, second] = fistful.sent.filter(({ transactions }) => transactions).map((step) => step.transactions[0]);
    expect(second.tag).toBe(first.tag);
    expect(second.lock.contentTag).toBe(first.lock.contentTag);
    expect(second.lock.data).not.toBe(first.lock.data);
  });

  it('splits a long history, and says which rows are still open', async () => {
    const many = Array.from({ length: 450 }, (_, index) => row(`r${index}`, index === 7 ? { status: 'pending' } : {}));
    expect(await send({ transactions: many })).toEqual({ added: 450, changed: 0 });
    expect(stepsOf()).toEqual(['start', 'parts/1', 'parts/2', 'parts/3', 'finish']);
    const finish = fistful.sent.at(-1);
    expect(finish).toMatchObject({ rows: 450, complete: true, from: '2026-03' });
    expect(finish.openTags).toEqual([fistful.sent[1].transactions[7].tag]);
  });

  it('leaves out a record of the institution that is too big, and still sends the row', async () => {
    const noise = Buffer.from(webcrypto.getRandomValues(new Uint8Array(60_000))).toString('hex');
    await send({ transactions: [row('a', { raw: [noise, noise, noise, noise, noise] })] });
    expect(fistful.sent[1].transactions[0].raw).toBeUndefined();
  });

  it('reports rows that could not be read, and from when', async () => {
    await send({ skipped: [{ date: '2026-02-09', reason: 'No amount' }, { reason: 'No date' }] });
    const finish = fistful.sent.at(-1);
    expect(finish.skippedFrom).toBe('2026-02');
    const sync = finish.step.split('/')[0];
    expect(sync).toBe('finish');
  });

  it('goes back to the oldest row that could not be read, however many there are', async () => {
    const skipped = Array.from({ length: 501 }, (_, index) => ({ date: index === 500 ? '2025-01-31' : '2026-03-01' }));
    await send({ skipped });
    expect(fistful.sent.at(-1).skippedFrom).toBe('2025-01');
  });

  it('says why when Fistful refuses, and does not ask again and again', async () => {
    fistful.state.refuses = [409, { type: 'key_changed' }];
    await expect(send()).rejects.toMatchObject({ type: 'key_changed' });
  });

  describe('without an answer', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout'] }));
    afterEach(() => vi.useRealTimers());

    /** Lets the locking, which takes real time, and the waits between two tries take turns */
    async function waitForTries(isEnough) {
      const giveUpAt = Date.now() + 4000;
      while (!isEnough() && Date.now() < giveUpAt) {
        await new Promise((resolve) => {
          setImmediate(resolve);
        });
        await vi.advanceTimersByTimeAsync(500);
      }
    }
    const countStarts = () => fistful.requests.filter(({ what }) => what === 'PUT syncs').length;

    it('repeats the same step', async () => {
      fistful.state.mayUpload = true;
      fistful.state.refuses = [503, { type: 'try_again' }];
      const result = send();
      await waitForTries(() => countStarts() === 2);
      fistful.state.refuses = null;
      let isOver = false;
      result.finally(() => {
        isOver = true;
      });
      await waitForTries(() => isOver);
      expect(await result).toEqual({ added: 1, changed: 0 });
      const [first, second] = fistful.requests.filter(({ what }) => what === 'PUT syncs');
      expect(second.body).toEqual(first.body);
    });

    it.each([
      ['is out of reach', { isDown: true }],
      ['keeps failing', { mayUpload: true, refuses: [503, { type: 'try_again' }] }],
    ])('gives up when Fistful %s', async (_name, state) => {
      Object.assign(fistful.state, state);
      let error;
      send().catch((caught) => {
        error = caught;
      });
      await waitForTries(() => error);
      expect(error).toBeInstanceOf(Error);
      expect(countStarts()).toBe(4);
    });
  });
});
