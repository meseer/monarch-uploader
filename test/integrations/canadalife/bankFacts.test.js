import source from '../../../src/integrations/canadalife/source/accountSource';
import { CanadaLifeTokenExpiredError } from '../../../src/integrations/canadalife/source/errors';
import { useSource } from '../../helpers/accountSource';
import { useBankDay, withoutRaw } from '../../helpers/bankFacts';

const contribution = (over = {}) => ({
  Date: '2026-03-02',
  Activity: 'New contribution',
  Amount: 300,
  InvestmentVehicleAndAccountLongName: 'Balanced fund',
  Units: 14.021,
  InterestRateOrUnitPrice: 21.3964,
  ...over,
});

const { read: readFacts, describeAccount } = useSource(source);

describe('Canada Life for Fistful', () => {
  useBankDay('2026-03-15T12:00:00');

  let activities;
  let api;
  beforeEach(() => {
    activities = [];
    const plan = {
      accountId: 'p',
      EnglishShortName: 'RRSP',
      LongNameEnglish: 'Group RRSP',
      EnrollmentDate: '2025-05-10T00:00:00',
    };
    api = {
      getAccounts: vi.fn(async () => [plan]),
      loadActivityReport: vi.fn(async () => ({ activities, closingBalance: 50000 })),
    };
  });
  const read = async (from = '2026-03') => readFacts(api, 'p', from);

  it('describes the plan, also one that is not listed any more', async () => {
    expect(await describeAccount(api, 'p', 'x')).toEqual({
      institution: 'canadalife',
      number: 'p',
      name: 'RRSP',
      type: 'investment',
      bankType: 'Group RRSP',
      plan: 'group_rrsp',
      currency: 'CAD',
      opened: '2025-05-10',
    });
    expect(await describeAccount(api, 'q', 'Old plan')).toEqual({
      institution: 'canadalife',
      number: 'q',
      name: 'Old plan',
      type: 'investment',
      currency: 'CAD',
    });
  });

  it('reads a contribution as the money and the fund bought with it', async () => {
    activities = [contribution()];
    const [paid, bought] = (await read()).transactions.map(withoutRaw);
    expect(paid).toMatchObject({
      kind: 'transfer',
      status: 'posted',
      date: '2026-03-02',
      amount: { amount: '300', currency: 'CAD' },
      description: 'New contribution',
    });
    expect(bought).toMatchObject({
      kind: 'buy',
      amount: { amount: '-300' },
      securities: [
        { security: { type: 'fund', name: 'Balanced fund' }, quantity: '14.021', price: { amount: '21.3964' } },
      ],
    });
  });

  it('finds a contribution again once it is invested', async () => {
    activities = [contribution({ Activity: 'New contribution  - awaiting investment', Units: null })];
    const [waiting, ...others] = (await read()).transactions;
    activities = [contribution()];
    expect(others).toEqual([]);
    expect(waiting.status).toBe('pending');
    expect((await read()).transactions[0].matchKeys).toEqual(waiting.matchKeys);
  });

  it('reads money that leaves, and a switch between funds', async () => {
    activities = [
      contribution({ Activity: 'Withdrawal', Amount: -300, Date: '2026-03-02T12:00:00Z' }),
      contribution({ Activity: 'You switched to another investment', Amount: -300, Units: -14 }),
      contribution({ InvestmentVehicleAndAccountLongName: '', Units: 0, InterestRateOrUnitPrice: 0 }),
    ];
    const rows = (await read()).transactions;
    expect(rows.map(({ kind, amount }) => [kind, amount?.amount])).toEqual([
      ['transfer', '-300'],
      ['sell', '300'],
      ['conversion', undefined],
      ['transfer', '300'],
      ['buy', '-300'],
    ]);
    expect(rows[1].securities[0].quantity).toBe('-14.021');
    expect(rows[2].securities[0].quantity).toBe('-14');
  });

  it('starts when the plan was opened, and gives the balance', async () => {
    expect(await read('2024-01')).toMatchObject({
      from: '2024-01',
      complete: true,
      balances: [{ points: [{ date: '2026-03-15', amount: '50000' }] }],
    });
    expect(api.loadActivityReport.mock.calls[0].slice(0, 3)).toEqual(['p', '2025-05-10', '2026-03-15']);
  });

  it('tells which rows and years it could not read', async () => {
    activities = [contribution({ Amount: null })];
    expect((await read()).skipped).toEqual([
      { date: '2026-03-02', description: 'New contribution', reason: 'It has no date, amount or description.' },
    ]);
    activities = [];
    api.getAccounts.mockResolvedValue([]);
    api.loadActivityReport.mockRejectedValueOnce(new Error('down'));
    const partial = await read('2024-01');
    expect(partial.complete).toBe(false);
    expect(partial.skipped).toHaveLength(1);
    expect(partial.skipped[0]).toEqual({
      date: '2024-01-01',
      reason: expect.stringMatching(/^2024-01-01 to .* could not be loaded\.$/),
    });
  });

  it('stops when the sign-in ran out, or when nothing could be loaded', async () => {
    api.loadActivityReport.mockRejectedValue(new Error('down'));
    await expect(read()).rejects.toThrow('down');
    api.getAccounts.mockResolvedValue([]);
    await expect(read('2024-01')).rejects.toThrow('down');
    api.loadActivityReport.mockRejectedValue(new CanadaLifeTokenExpiredError('expired'));
    await expect(read('2024-01')).rejects.toThrow('expired');
  });

  describe('when the sync is over', () => {
    const load = (signal) =>
      source
        .open(api, { accountId: 'p', displayName: 'x', known: {} })
        .load('2026-02-01', { onProgress: () => {}, signal });

    it('does not ask for the balance after the sign-in ran out', async () => {
      api.loadActivityReport.mockRejectedValue(new CanadaLifeTokenExpiredError('expired'));
      const data = await load();
      expect(() => data.balance()).toThrow('expired');
      expect(() => data.rows('2026-02-01')).toThrow('expired');
      expect(api.loadActivityReport).toHaveBeenCalledTimes(1);
    });

    it('does not ask for the balance after a cancel', async () => {
      const cancel = new AbortController();
      api.loadActivityReport.mockImplementation(async () => {
        cancel.abort();
        throw new Error('aborted');
      });
      const data = await load(cancel.signal);
      expect(() => data.balance()).toThrow('Cancelled');
      expect(api.loadActivityReport).toHaveBeenCalledTimes(1);
    });
  });

  it('still has the balance when the plans could not be listed, and asks again for a day that failed', async () => {
    const reader = source.open(api, { accountId: 'p', displayName: 'x', known: {} });
    api.getAccounts.mockRejectedValueOnce(new Error('list down'));
    const callbacks = { onProgress: () => {} };
    const data = await reader.load('2026-02-01', callbacks);
    expect(data.balance()).toBe(50000);
    expect(() => data.rows('2026-02-01')).toThrow('list down');

    api.loadActivityReport.mockRejectedValueOnce(new Error('day down'));
    const { signal } = new AbortController();
    const history = await data.balanceHistory('2026-03-12', { ...callbacks, signal });
    expect(history.map(({ date }) => date)).toContain('2026-03-12');
    expect(api.loadActivityReport.mock.lastCall[3]).toBe(signal);
  });
});
