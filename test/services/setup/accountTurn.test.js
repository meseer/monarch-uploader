import { webcrypto } from 'node:crypto';
import monarchApi, { NothingUploadedError } from '../../../src/api/monarch';
import { registerIntegration, clearRegistry } from '../../../src/core/integrationRegistry';
import questrade from '../../../src/integrations/questrade/manifest';
import { uploadTransactionsAndSaveRefs } from '../../../src/services/common/transactionUpload';
import { forgetUploads } from '../../../src/services/setup/accountRecord';
import { startAccountTurn } from '../../../src/services/setup/accountTurn';
import { createSetupLock } from '../../../src/services/setup/setupLock';
import * as setupSession from '../../../src/services/setup/setupSession';
import { formatDaysAgoLocal } from '../../../src/core/utils';
import { createFakeFistful } from '../../helpers/fakeFistful';

const today = formatDaysAgoLocal(0);
const yesterday = formatDaysAgoLocal(1);
const upload = (id, date = today) => ({ id, date, merchant: `Shop ${id}` });
const browserWith = (...uploads) => ({
  questrade_accounts_list: JSON.stringify([
    { questradeAccount: { id: '1', nickname: 'TFSA' }, uploadedTransactions: uploads },
  ]),
});

beforeAll(() => vi.stubGlobal('crypto', webcrypto));
afterAll(() => vi.unstubAllGlobals());

describe('account turn', () => {
  let fistful;
  let shared;
  let laptop;
  let desktop;
  /** What Monarch has, by id */
  let monarch;
  const account = (browser) => JSON.parse(browser.questrade_accounts_list)[0];
  const ids = (browser) => account(browser).uploadedTransactions.map(({ id }) => id);
  const unconfirmed = (browser) =>
    account(browser)
      .uploadedTransactions.filter(({ isConfirmed }) => isConfirmed === false)
      .map(({ id }) => id);
  const start = (browser) => {
    fistful.use(browser);
    return startAccountTurn('questrade', '1');
  };
  const waitOutTurn = () => {
    fistful.state.now += 181;
  };

  /** The end of a sync: upload what this browser does not know of yet */
  async function sync(browser, atBank) {
    const turn = await start(browser);
    try {
      const refs = atBank.filter(({ id }) => !ids(browser).includes(id));
      if (refs.length === 0) return;
      await uploadTransactionsAndSaveRefs({
        integrationId: 'questrade',
        sourceAccountId: '1',
        monarchAccountId: 'm1',
        csvData: refs.map(({ id }) => id).join(),
        filename: 'x.csv',
        transactionRefs: refs,
        transactions: refs,
        turn,
      });
    } finally {
      await turn.finish();
    }
  }

  beforeEach(async () => {
    clearRegistry();
    registerIntegration({ manifest: questrade, api: {}, auth: {}, injectionPoint: {} });
    fistful = createFakeFistful();
    shared = { lock: await createSetupLock('11'.repeat(32)), owner: 'sam' };
    shared.lock.generation = 0;
    vi.spyOn(setupSession, 'getSharedSetup').mockImplementation(() => shared);
    monarch = [];
    vi.spyOn(monarchApi, 'uploadTransactions').mockImplementation(async (_account, csv) => {
      monarch.push(...csv.split(','));
      return true;
    });
    laptop = browserWith();
    desktop = browserWith();
  });

  afterEach(() => vi.restoreAllMocks());

  it('is not needed when the setup is not on Fistful', async () => {
    shared = null;
    expect(await start(laptop)).toBeNull();
    expect(fistful.requests).toEqual([]);
  });

  it('ends the turn when the page goes away, and only once', async () => {
    await start(laptop);
    const ends = () => fistful.requests.filter(({ what }) => what === 'DELETE accounts/turns').length;

    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('pagehide'));
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(ends()).toBe(1);
  });

  it('uploads in one browser what the other one has not', async () => {
    await sync(laptop, [upload('a', yesterday)]);
    await sync(desktop, [upload('b'), upload('a', yesterday)]);
    await sync(laptop, [upload('b'), upload('a', yesterday)]);
    expect(monarch).toEqual(['a', 'b']);
    expect([ids(laptop), unconfirmed(laptop)]).toEqual([['b', 'a'], []]);
  });

  it('puts together what both knew before, newest first', async () => {
    laptop = browserWith(upload('a'), upload('c', formatDaysAgoLocal(3)));
    desktop = browserWith(upload('b', yesterday), 'old id');
    await sync(laptop, []);
    await sync(desktop, []);
    await sync(laptop, []);
    expect(ids(laptop)).toEqual(['a', 'b', 'c', 'old id']);
    expect(ids(desktop)).toEqual(['a', 'b', 'c', 'old id']);
    const count = fistful.batches.size;
    await sync(laptop, []);
    expect(fistful.batches.size).toBe(count);
  });

  it('keeps two transactions with the same id apart', async () => {
    laptop = browserWith(upload('a'), upload('a'));
    desktop = browserWith(upload('a'));
    await sync(laptop, []);
    await sync(desktop, []);
    expect(ids(desktop)).toEqual(['a', 'a']);
  });

  it('brings back what the storage lost', async () => {
    const before = structuredClone(laptop);
    await sync(laptop, [upload('a')]);
    await sync(before, [upload('a')]);
    expect(monarch).toEqual(['a']);
  });

  it('shows Fistful nothing about the account or its transactions', async () => {
    await sync(laptop, [upload('secret-id')]);
    expect(JSON.stringify([fistful.requests, [...fistful.batches.values()], [...fistful.turns.keys()]])).not.toMatch(
      /secret-id|Shop|questrade|TFSA/,
    );
  });

  it('writes a long list down in several batches', async () => {
    await sync(
      laptop,
      Array.from({ length: 1100 }, (_, i) => upload(`t${i}`)),
    );
    expect([fistful.batches.size, [...fistful.batches.values()].every(({ uploaded }) => uploaded)]).toEqual([3, true]);
  });

  it('keeps the record as long as the account keeps its own', async () => {
    await sync(laptop, [upload('a', yesterday)]);
    expect([...fistful.batches.values()][0].keepUntil).toBe(formatDaysAgoLocal(-91));
  });

  describe("when it is somebody else's turn", () => {
    it('says who has it and for how long', async () => {
      await start(laptop);
      await expect(start(desktop)).rejects.toThrow(
        'Another browser (Firefox on Linux) is syncing this account. Wait for it to finish, or try again in 3 minutes if it has stopped.',
      );
    });

    it('goes on once the other page was closed for 3 minutes', async () => {
      await start(laptop);
      waitOutTurn();
      await sync(desktop, [upload('a')]);
      expect(monarch).toEqual(['a']);
    });

    it('uploads nothing from a page that slept through its turn', async () => {
      const slept = await start(laptop);
      waitOutTurn();
      await sync(desktop, [upload('a')]);
      fistful.use(laptop);
      await expect(slept.recordUpload([upload('a')])).rejects.toThrow('Another browser took over this account');
      expect([...fistful.batches.values()]).toHaveLength(1);
    });

    it('takes back what it wrote down when it was overtaken right before the upload', async () => {
      const turn = await start(laptop);
      fistful.state.before = (what) => {
        if (what !== 'PUT accounts/turns') return;
        fistful.state.before = null;
        fistful.turns.set([...fistful.turns.keys()][0], { turn: 'other', endsAt: fistful.state.now + 180 });
      };
      await expect(turn.recordUpload([upload('a')])).rejects.toThrow('nothing was uploaded');
      expect(fistful.batches.size).toBe(0);
    });

    it('stays ours for a long sync', async () => {
      vi.useFakeTimers();
      try {
        const turn = await start(laptop);
        for (let minute = 0; minute < 10; minute += 1) {
          fistful.state.now += 60;
          await vi.advanceTimersByTimeAsync(60 * 1000);
        }
        await expect(turn.recordUpload([upload('a')])).resolves.toBeDefined();
        await turn.finish();
        const count = fistful.requests.length;
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
        expect(fistful.requests).toHaveLength(count);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('when Fistful can not be used', () => {
    it('does not start', async () => {
      fistful.state.isDown = true;
      await expect(start(laptop)).rejects.toThrow("Fistful can't be reached");
    });

    it('gives the turn back when the record can not be read', async () => {
      fistful.state.before = (what) => {
        if (what === 'GET accounts/batches') throw new Error('broken');
      };
      await expect(start(laptop)).rejects.toThrow("Fistful can't be reached");
      fistful.state.before = null;
      await expect(start(desktop)).resolves.not.toBeNull();
    });

    it('uploads nothing that it could not write down', async () => {
      const turn = await start(laptop);
      fistful.state.isDown = true;
      await expect(turn.recordUpload([upload('a')])).rejects.toThrow('nothing was uploaded');
      expect(monarch).toEqual([]);
    });

    it('asks for the new key when the record is locked with another one', async () => {
      await sync(laptop, [upload('a')]);
      shared = { ...shared, lock: await createSetupLock('22'.repeat(32)) };
      shared.lock.nameFor = async () => [...fistful.batches.values()][0].account;
      const drop = vi.spyOn(setupSession, 'dropSetupKey').mockImplementation(() => undefined);
      await expect(start(desktop)).rejects.toThrow('sync again to unlock it');
      expect(drop).toHaveBeenCalled();
    });
  });

  describe('when nobody knows whether an upload arrived', () => {
    const lose = () => monarchApi.uploadTransactions.mockRejectedValueOnce(new Error('network'));

    it('counts as uploaded in every browser, and is marked', async () => {
      lose();
      await expect(sync(laptop, [upload('a')])).rejects.toThrow('marked "Not confirmed"');
      expect(unconfirmed(laptop)).toEqual(['a']);
      await sync(desktop, [upload('a')]);
      expect([monarch, unconfirmed(desktop)]).toEqual([[], ['a']]);
    });

    it('is uploaded again once the user deleted it, by whichever browser comes first', async () => {
      lose();
      await expect(sync(laptop, [upload('a')])).rejects.toThrow();
      await sync(desktop, []);
      fistful.use(laptop);
      forgetUploads('questrade', '1', new Set(['a']));
      await sync(laptop, []);
      await sync(desktop, [upload('a')]);
      await sync(laptop, [upload('a')]);
      expect([monarch, unconfirmed(laptop)]).toEqual([['a'], []]);
    });

    it("does not forget twice when Fistful's answer was lost", async () => {
      await sync(laptop, [upload('a')]);
      forgetUploads('questrade', '1');
      const stale = structuredClone(laptop);
      await sync(laptop, [upload('a')]);
      await sync(stale, [upload('a')]);
      expect(monarch).toEqual(['a', 'a']);
    });
  });

  it('forgets an upload that Monarch refused', async () => {
    monarchApi.uploadTransactions.mockRejectedValueOnce(new NothingUploadedError(new Error('Not a CSV')));
    await expect(sync(laptop, [upload('a')])).rejects.toThrow('Not a CSV');
    expect([ids(laptop), fistful.batches.size]).toEqual([[], 0]);
    await sync(desktop, [upload('a')]);
    expect(monarch).toEqual(['a']);
  });

  it.each([
    [true, 'confirms'],
    [false, 'takes back'],
  ])('%s: %s an upload later if Fistful was out of reach', async (arrived) => {
    if (!arrived)
      monarchApi.uploadTransactions.mockImplementationOnce(async () => {
        fistful.state.isDown = true;
        throw new NothingUploadedError(new Error('refused'));
      });
    else
      monarchApi.uploadTransactions.mockImplementationOnce(async () => {
        fistful.state.isDown = true;
        monarch.push('a');
        return true;
      });
    await sync(laptop, [upload('a')]).catch(() => undefined);
    fistful.state.isDown = false;
    waitOutTurn();
    await sync(laptop, [upload('a')]);
    await sync(desktop, [upload('a')]);
    expect([monarch, unconfirmed(desktop)]).toEqual([['a'], []]);
  });

  it('starts anew for another person, and after a new key', async () => {
    await sync(laptop, [upload('a')]);
    fistful.changeKey();
    shared.lock.generation = fistful.state.generation;
    await sync(laptop, []);
    await sync(desktop, [upload('a')]);
    expect(monarch).toEqual(['a']);
    fistful = createFakeFistful();
    shared = { ...shared, owner: 'robin' };
    shared.lock.generation = 0;
    await sync(laptop, []);
    expect(fistful.batches.size).toBe(1);
  });

  it.each(['another browser', 'the same browser'])(
    'never uploads twice, and shows what may be missing, wherever a page is closed and %s goes on',
    async (next) => {
      const outcomes = { missing: 0, uploaded: 0 };
      for (let closedAfter = 0; closedAfter < 12; closedAfter += 1) {
        fistful = createFakeFistful();
        monarch = [];
        const closed = browserWith();
        let requests = 0;
        const isOpen = () => requests <= closedAfter;
        monarchApi.uploadTransactions.mockImplementationOnce(async () => {
          requests += 1;
          if (!isOpen()) return new Promise(() => undefined);
          monarch.push('a');
          return true;
        });
        fistful.use(closed);
        const send = global.GM_xmlhttpRequest;
        global.GM_xmlhttpRequest = (request) => {
          requests += 1;
          if (isOpen()) send(request);
        };
        startAccountTurn('questrade', '1')
          .then(async (turn) => {
            await uploadTransactionsAndSaveRefs({
              integrationId: 'questrade',
              sourceAccountId: '1',
              monarchAccountId: 'm1',
              csvData: 'a',
              filename: 'x.csv',
              transactionRefs: [upload('a')],
              transactions: [],
              turn,
            });
            await turn.finish();
          })
          .catch(() => undefined);
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
        const uploadedByClosed = monarch.length;
        monarchApi.uploadTransactions.mockReset().mockImplementation(async (_account, csv) => {
          monarch.push(...csv.split(','));
          return true;
        });

        waitOutTurn();
        fistful.use(closed);
        const other = next === 'the same browser' ? closed : browserWith();
        await sync(other, [upload('a')]);
        expect(monarch.length).toBeLessThanOrEqual(1);
        if (monarch.length === 0) {
          expect(unconfirmed(other)).toEqual(['a']);
          outcomes.missing += 1;
        }
        outcomes.uploaded += uploadedByClosed;
      }
      expect(outcomes.missing).toBeGreaterThan(0);
      expect(outcomes.uploaded).toBeGreaterThan(0);
    },
  );
});
