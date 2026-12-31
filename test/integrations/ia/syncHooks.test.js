import source from '../../../src/integrations/ia/source/accountSource';
import syncHooks from '../../../src/integrations/ia/sinks/monarch/syncHooks';
import { buildSettledRows, processRow } from '../../../src/integrations/ia/sinks/monarch/transactions';
import { useSource } from '../../helpers/accountSource';

const { fetchTransactions } = useSource(source, syncHooks);
const contract = { no: '7654321', type: 'PART' };

const cashRow = (overrides = {}) => ({
  date: '2025-01-15',
  typeLabel: 'Contribution',
  amount: 100,
  accountLabel: 'Regular account',
  subKey: 'regular',
  unitValue: 0,
  option: 'Transitory Account',
  units: 0,
  ...overrides,
});
const fundRow = (overrides = {}) => ({
  date: '2025-01-15',
  typeLabel: 'Contribution investment',
  amount: 60,
  accountLabel: 'Regular account',
  subKey: 'regular',
  unitValue: 20,
  option: 'Fund 1',
  units: 3,
  ...overrides,
});

describe('buildSettledRows', () => {
  it('classifies rows, attaches reference numbers and sorts oldest first', async () => {
    const { settled, invalid } = await buildSettledRows(contract, 'regular', [
      cashRow({ date: '2025-02-01' }),
      cashRow({ date: '2025-01-01' }),
      fundRow({ date: '2025-01-01' }),
    ]);
    expect(invalid).toEqual([]);
    expect(settled.map((r) => r.date)).toEqual(['2025-01-01', '2025-01-01', '2025-02-01']);
    settled.forEach((r) => expect(r.referenceNumber).toMatch(/^ia:[0-9a-f]{16}$/));
  });

  it('generates the same ids on every run (stable dedup)', async () => {
    const rows = [cashRow(), fundRow()];
    const first = await buildSettledRows(contract, 'regular', rows);
    const second = await buildSettledRows(contract, 'regular', rows);
    expect(first.settled.map((r) => r.referenceNumber)).toEqual(second.settled.map((r) => r.referenceNumber));
  });

  it('gives identical rows on the same day distinct ids via an occurrence index', async () => {
    const { settled } = await buildSettledRows(contract, 'regular', [cashRow(), cashRow(), cashRow()]);
    expect(new Set(settled.map((r) => r.referenceNumber)).size).toBe(3);
  });

  it('keeps ids for earlier rows unchanged when a new identical row is added later', async () => {
    const before = await buildSettledRows(contract, 'regular', [cashRow(), cashRow()]);
    const after = await buildSettledRows(contract, 'regular', [cashRow(), cashRow(), cashRow()]);
    expect(after.settled.slice(0, 2).map((r) => r.referenceNumber)).toEqual(
      before.settled.map((r) => r.referenceNumber),
    );
  });

  it('does not depend on localized labels, so switching the portal language creates no duplicates', async () => {
    const english = await buildSettledRows(contract, 'regular', [cashRow(), fundRow()]);
    const french = await buildSettledRows(contract, 'regular', [
      cashRow({ typeLabel: 'Cotisation', accountLabel: 'Compte régulier', option: 'Compte transitoire' }),
      fundRow({ typeLabel: 'Investissement cotisation', accountLabel: 'Compte régulier', option: 'Fonds 1' }),
    ]);
    expect(french.settled.map((r) => r.referenceNumber)).toEqual(english.settled.map((r) => r.referenceNumber));
  });

  it('gives different ids to different contracts, contribution types, amounts and dates', async () => {
    const base = (await buildSettledRows(contract, 'regular', [cashRow()])).settled[0].referenceNumber;
    const ids = await Promise.all([
      buildSettledRows({ no: '1111111', type: 'PART' }, 'regular', [cashRow()]),
      buildSettledRows(contract, 'employer', [cashRow()]),
      buildSettledRows(contract, 'regular', [cashRow({ amount: 101 })]),
      buildSettledRows(contract, 'regular', [cashRow({ date: '2025-01-16' })]),
    ]);
    ids.forEach(({ settled }) => expect(settled[0].referenceNumber).not.toBe(base));
  });

  it('reports unclassifiable rows as invalid, without amounts or account details', async () => {
    const { settled, invalid } = await buildSettledRows(contract, 'regular', [
      cashRow({ typeLabel: 'Adjustment' }),
      cashRow(),
    ]);
    expect(settled).toHaveLength(1);
    expect(invalid).toEqual([
      {
        date: '2025-01-15',
        description: 'Adjustment',
        reasons: ['Skipped because the direction of this cash transaction is unknown.'],
      },
    ]);
  });
});

describe('processRow', () => {
  const settle = async (row) => (await buildSettledRows(contract, 'regular', [row])).settled[0];

  it('maps a contribution to a positive Transfer', async () => {
    const tx = processRow(await settle(cashRow()));
    expect(tx).toMatchObject({
      date: '2025-01-15',
      merchant: 'Contribution',
      amount: 100,
      autoCategory: 'Transfer',
      isPending: false,
      pendingId: null,
      notes: '',
    });
    expect(tx.originalStatement).toBe('Contribution | Regular account');
  });

  it('maps a fund purchase to a negative Buy named after the fund, with units in the notes', async () => {
    const tx = processRow(await settle(fundRow({ units: 2.5, unitValue: 40.12345678901234 })));
    expect(tx).toMatchObject({ merchant: 'Fund 1', amount: -60, autoCategory: 'Buy' });
    expect(tx.notes).toBe('2.5 units @ 40.1235');
  });

  it('maps outflows with the opposite signs', async () => {
    expect(processRow(await settle(fundRow({ typeLabel: 'Withdrawal investment', units: -3 })))).toMatchObject({
      amount: 60,
      autoCategory: 'Sell',
    });
    expect(processRow(await settle(cashRow({ typeLabel: 'Withdrawal' })))).toMatchObject({
      amount: -100,
      autoCategory: 'Transfer',
      merchant: 'Withdrawal',
    });
    expect(processRow(await settle(cashRow({ typeLabel: 'Fees', amount: 12.5 })))).toMatchObject({
      amount: -12.5,
      autoCategory: 'Financial Fees',
      merchant: 'Fees',
    });
  });

  it('nets a contribution to zero across its Transfer and Buy rows', async () => {
    const { settled } = await buildSettledRows(contract, 'regular', [
      cashRow(),
      fundRow({ amount: 60 }),
      fundRow({ amount: 40, option: 'Fund 2', units: 2 }),
    ]);
    const total = settled.map((r) => processRow(r).amount).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(0, 2);
  });

  it('rounds amounts to cents', async () => {
    expect(processRow(await settle(cashRow({ amount: 10.005000001 }))).amount).toBe(10.01);
  });
});

describe('syncHooks', () => {
  const accountId = `${contract.no}-${contract.type}-regular`;

  it('fetches, classifies and reports invalid rows', async () => {
    const api = {
      getTransactions: vi.fn().mockResolvedValue({
        rows: [cashRow(), cashRow({ typeLabel: 'Adjustment' })],
        invalid: [{ description: 'bad row', reasons: ['the date is not in YYYY-MM-DD format'] }],
      }),
    };
    const onProgress = vi.fn();
    const result = await fetchTransactions(api, accountId, '2025-01-01', { onProgress });
    expect(api.getTransactions).toHaveBeenCalledWith(accountId, '2025-01-01');
    expect(result.settled).toHaveLength(1);
    expect(result.pending).toEqual([]);
    expect(result.invalid).toHaveLength(2);
    expect(onProgress).toHaveBeenCalled();
  });

  it('gives each sink its own days of one export', async () => {
    const unread = (date) => ({ date, description: 'bad row', reasons: ['x'] });
    const getTransactions = vi.fn().mockResolvedValue({
      rows: [cashRow({ date: '2024-12-31' }), cashRow()],
      invalid: [unread('2024-12-31'), unread('2025-01-02'), unread(undefined)],
    });
    const api = { getTransactions, getBalance: vi.fn().mockResolvedValue({ currentBalance: 5 }) };
    const data = await source.open(api, { accountId, known: {} }).load('2024-12-01', { onProgress: vi.fn() });
    expect(data.rows('2025-01-01')).toMatchObject({
      settled: [cashRow()],
      invalid: [unread('2025-01-02'), unread(undefined)],
    });
    expect((await data.toFacts('2024-12-01')).transactions).toHaveLength(2);
    expect(data.balance()).toBe(5);
    expect(getTransactions).toHaveBeenCalledTimes(1);
  });

  it('exposes the reference number for dedup and has no pending support', async () => {
    const { settled } = await fetchTransactions(
      { getTransactions: vi.fn().mockResolvedValue({ rows: [cashRow()], invalid: [] }) },
      accountId,
      '2025-01-01',
      { onProgress: vi.fn() },
    );
    const processed = syncHooks.processTransactions(settled, [], { includePending: false });
    expect(processed.pending).toEqual([]);
    expect(syncHooks.getSettledRefId(processed.settled[0])).toBe(settled[0].referenceNumber);
    expect(syncHooks.getPendingRefId()).toBe('');
  });

  it('keeps categories as assigned', async () => {
    const txs = [{ autoCategory: 'Buy' }];
    expect(await syncHooks.resolveCategories(txs, accountId)).toBe(txs);
  });

  it('always notes fund details and adds the contribution type only when asked', () => {
    const tx = { notes: '2 units @ 20', details: 'Regular account' };
    expect(syncHooks.buildTransactionNotes(tx, { storeTransactionDetailsInNotes: false })).toBe('2 units @ 20');
    expect(syncHooks.buildTransactionNotes(tx, { storeTransactionDetailsInNotes: true })).toBe(
      '2 units @ 20\nRegular account',
    );
    expect(
      syncHooks.buildTransactionNotes(
        { notes: '', details: 'Regular account' },
        { storeTransactionDetailsInNotes: false },
      ),
    ).toBe('');
  });

  it('suggests the oldest transaction date of the account as the first sync date', async () => {
    const api = {
      getEarliestAvailableDate: vi.fn().mockResolvedValue('2021-01-01'),
      getTransactions: vi.fn().mockResolvedValue({
        rows: [cashRow({ date: '2023-05-01' }), cashRow({ date: '2022-03-15' }), fundRow({ date: '2024-01-01' })],
        invalid: [],
      }),
    };
    expect(await source.suggestStartDate(api, accountId)).toEqual({
      date: '2022-03-15',
      description: 'Date of the oldest transaction in this account',
    });
    expect(api.getTransactions).toHaveBeenCalledWith(accountId, '2021-01-01');
  });

  it('suggests nothing when the account has no transactions or no year is offered', async () => {
    const empty = {
      getEarliestAvailableDate: vi.fn().mockResolvedValue('2021-01-01'),
      getTransactions: vi.fn().mockResolvedValue({ rows: [], invalid: [] }),
    };
    expect(await source.suggestStartDate(empty, accountId)).toBeNull();

    const noYears = { getEarliestAvailableDate: vi.fn().mockResolvedValue(null), getTransactions: vi.fn() };
    expect(await source.suggestStartDate(noYears, accountId)).toBeNull();
    expect(noYears.getTransactions).not.toHaveBeenCalled();
  });

  it('suggests nothing when a lookup fails', async () => {
    expect(
      await source.suggestStartDate({ getEarliestAvailableDate: vi.fn().mockRejectedValue(new Error('x')) }, accountId),
    ).toBeNull();
    const failing = {
      getEarliestAvailableDate: vi.fn().mockResolvedValue('2021-01-01'),
      getTransactions: vi.fn().mockRejectedValue(new Error('Not signed in')),
    };
    expect(await source.suggestStartDate(failing, accountId)).toBeNull();
  });

  it('stores the account entry without any identifier beyond the contract and contribution type', () => {
    const entry = syncHooks.buildAccountEntry({
      accountId,
      displayName: 'iA Group RRSP – Regular',
      no: contract.no,
      type: contract.type,
      contractLabel: 'RRSP',
      subKey: 'regular',
      subLabel: 'Regular',
    });
    expect(entry).toEqual({
      id: accountId,
      accountId,
      no: contract.no,
      type: contract.type,
      contractLabel: 'RRSP',
      subKey: 'regular',
      subLabel: 'Regular',
      nickname: 'iA Group RRSP – Regular',
      displayName: 'iA Group RRSP – Regular',
    });
    expect(entry).not.toHaveProperty('pid');
  });

  describe('balance reconstruction', () => {
    it('returns the contributions and withdrawals of the fetched window as metadata', async () => {
      const result = await fetchTransactions(
        {
          getTransactions: vi.fn().mockResolvedValue({
            rows: [
              cashRow({ date: '2025-01-02' }),
              fundRow({ date: '2025-01-02' }),
              cashRow({ date: '2025-01-09', typeLabel: 'Withdrawal', amount: 30 }),
            ],
            invalid: [],
          }),
        },
        accountId,
        '2025-01-01',
        { onProgress: vi.fn() },
      );
      expect(result.metadata.cashFlows).toEqual([
        { date: '2025-01-02', amount: 100 },
        { date: '2025-01-09', amount: -30 },
      ]);
    });

    const flows = [
      { date: '2025-01-02', amount: 100 },
      { date: '2025-01-04', amount: 50 },
    ];

    it('builds the first-sync history from zero and ends with the real balance', () => {
      const history = syncHooks.buildBalanceHistory({
        currentBalance: 400,
        metadata: { cashFlows: flows },
        fromDate: '2025-01-01',
        invertBalance: true,
        firstSync: true,
        previousBalance: null,
        today: '2025-01-05',
      });
      expect(history).toEqual([
        { date: '2025-01-01', amount: 0 },
        { date: '2025-01-02', amount: 100 },
        { date: '2025-01-03', amount: 100 },
        { date: '2025-01-04', amount: 150 },
        { date: '2025-01-05', amount: 400 },
      ]);
    });

    it('builds a later history on top of the previous sync without touching its day', () => {
      const history = syncHooks.buildBalanceHistory({
        currentBalance: 400,
        metadata: { cashFlows: flows },
        fromDate: '2024-12-20',
        invertBalance: true,
        firstSync: false,
        previousBalance: { date: '2025-01-02', amount: 300 },
        today: '2025-01-05',
      });
      expect(history).toEqual([
        { date: '2025-01-03', amount: 300 },
        { date: '2025-01-04', amount: 350 },
        { date: '2025-01-05', amount: 400 },
      ]);
    });

    it('applies the Monarch sign convention (invertBalance off negates)', () => {
      const history = syncHooks.buildBalanceHistory({
        currentBalance: 400,
        metadata: { cashFlows: flows },
        fromDate: '2025-01-01',
        invertBalance: false,
        previousBalance: null,
        today: '2025-01-05',
      });
      expect(history.map((h) => h.amount)).toEqual([0, -100, -100, -150, -400]);
    });

    it('still reports today when there are no flows or no baseline data (never uploads nothing)', () => {
      const history = syncHooks.buildBalanceHistory({
        currentBalance: 400,
        metadata: {},
        fromDate: '2025-01-05',
        invertBalance: true,
        previousBalance: null,
        today: '2025-01-05',
      });
      expect(history).toEqual([{ date: '2025-01-05', amount: 400 }]);
    });

    it('returns null when the balance is unknown', () => {
      expect(
        syncHooks.buildBalanceHistory({
          currentBalance: null,
          metadata: {},
          fromDate: '2025-01-01',
          invertBalance: true,
        }),
      ).toBeNull();
    });
  });
});
