import { readFromInstitution, readHeld } from '../../../src/services/common/accountReads';

const callbacks = { onProgress: () => {} };
const rows = (from) => ({ settled: [from], pending: [], metadata: {} });
const setUp = (data, hooks = {}) => readHeld(async () => ({ rows, balance: () => 5, ...data }), hooks, 'a');

describe('what a sync takes from the data that is held', () => {
  it('is there once the account is loaded, with or without its rows', async () => {
    const reads = setUp({ creditLimit: () => 100 });
    await expect(reads.balance()).rejects.toThrow('The account was not loaded');
    await reads.load('2026-03-01', callbacks);
    expect([await reads.balance(), await reads.creditLimit()]).toEqual([5, 100]);
    expect((await reads.rows('2026-03-02', callbacks)).settled).toEqual(['2026-03-02']);
  });

  it('says why the account could not be loaded', async () => {
    const reads = readHeld(() => Promise.reject(new Error('Signed out')), {}, 'a');
    await reads.load('2026-03-01', callbacks);
    await expect(reads.balance()).rejects.toThrow('Signed out');
    await expect(reads.rows('2026-03-01', callbacks)).rejects.toThrow('Signed out');
  });

  it('gives the details of rows, or null where there are none', async () => {
    const [some, none] = [setUp({ readDetails: async (row) => `more of ${row}` }), setUp({})];
    await Promise.all([some, none].map((reads) => reads.load('2026-03-01', callbacks)));
    expect([await some.readDetails('a row'), await none.readDetails('a row')]).toEqual(['more of a row', null]);
  });
});

describe('the balance history', () => {
  const rebuildBalances = vi.fn(async ({ fromDate, currentBalance, readRows }) => [
    { date: (await readRows('2026-02-01')).settled[0], amount: 1 },
    { date: fromDate, amount: currentBalance },
  ]);
  const read = async (...given) => {
    const reads = setUp(...given);
    await reads.load('2026-03-01', callbacks);
    return reads.balanceHistory('2026-03-01', callbacks);
  };

  it("is the institution's own", async () => {
    const own = [{ date: '2026-03-01', amount: 2 }];
    expect(await read({ balanceHistory: async () => own }, { rebuildBalances })).toBe(own);
    expect(rebuildBalances).not.toHaveBeenCalled();
  });

  it('is rebuilt from the rows, also from earlier ones, where there is none', async () => {
    expect(await read({}, { rebuildBalances })).toEqual([
      { date: '2026-02-01', amount: 1 },
      { date: '2026-03-01', amount: 5 },
    ]);
  });

  it('is null where it cannot be rebuilt', async () => {
    expect(await read({})).toBeNull();
    expect(await read({ balance: () => null }, { rebuildBalances })).toBeNull();
  });
});

it('has no details for an institution that is still asked by the hooks', async () => {
  const reads = readFromInstitution({}, {}, 'a');
  await reads.load('2026-03-01', callbacks);
  expect(await reads.readDetails('a row')).toBeNull();
});
