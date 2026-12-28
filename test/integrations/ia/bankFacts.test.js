import bankFacts from '../../../src/integrations/ia/sinks/fistful/bankFacts';
import { useBankDay, withoutRaw } from '../../helpers/bankFacts';

const cash = (over = {}) => ({
  date: '2026-03-02',
  typeLabel: 'Contribution',
  amount: 250,
  unitValue: 0,
  option: '',
  units: 0,
  ...over,
});
const fund = (over = {}) => cash({ amount: 125, unitValue: 20.9666, option: 'Global equity', units: 5.96187, ...over });

describe('iA for Fistful', () => {
  useBankDay('2026-03-15T12:00:00');

  let list;
  let api;
  beforeEach(() => {
    list = { rows: [], invalid: [] };
    api = {
      getEarliestAvailableDate: vi.fn(async () => '2021-01-01'),
      getTransactions: vi.fn(async () => list),
      getBalance: vi.fn(async () => ({ currentBalance: 18250.75 })),
    };
  });
  const read = () => bankFacts.read(api, '1-2-employer', '2026-03');

  it('describes one part of a plan', async () => {
    const known = { contractLabel: 'RRSP', subLabel: 'Employer' };
    expect(await bankFacts.describeAccount(api, '1-2-employer', 'iA RRSP', known)).toEqual({
      institution: 'ia',
      number: '1-2-employer',
      name: 'iA RRSP',
      type: 'investment',
      bankType: 'RRSP, Employer',
      plan: 'group_rrsp',
      currency: 'CAD',
    });
    expect(await bankFacts.describeAccount(api, 'x', 'iA')).not.toHaveProperty('plan');
  });

  it('reads a contribution, and the funds that were bought with it', async () => {
    list.rows = [cash(), fund(), fund()];
    const [paid, bought, again] = (await read()).transactions.map(withoutRaw);
    expect(paid).toEqual({
      id: expect.stringMatching(/^made:/),
      idFrom: 'made',
      status: 'posted',
      date: '2026-03-02',
      kind: 'transfer',
      bankType: 'Contribution',
      amount: { amount: '250', currency: 'CAD' },
      description: 'Contribution',
    });
    expect(bought).toMatchObject({
      kind: 'buy',
      amount: { amount: '-125' },
      securities: [
        {
          security: { type: 'fund', name: 'Global equity' },
          quantity: '5.96187',
          price: { amount: '20.9666', currency: 'CAD' },
        },
      ],
    });
    expect(again.id).not.toBe(bought.id);
  });

  it('reads what goes out', async () => {
    list.rows = [
      cash({ typeLabel: 'Withdrawal' }),
      cash({ typeLabel: 'Admin fee' }),
      fund({ typeLabel: 'Withdrawal' }),
    ];
    const rows = (await read()).transactions;
    expect(rows.map(({ kind, amount }) => [kind, amount.amount])).toEqual([
      ['transfer', '-250'],
      ['fee', '-250'],
      ['sell', '125'],
    ]);
    expect(rows[2].securities[0].quantity).toBe('-5.96187');
  });

  it('tells what it could not read', async () => {
    list = {
      rows: [cash({ typeLabel: 'Adjustment' })],
      invalid: [{ date: '2026-03-01', reasons: ['No date', 'No amount'] }],
    };
    expect((await read()).skipped).toEqual([
      { date: '2026-03-01', reason: 'No date. No amount' },
      { date: '2026-03-02', description: 'Adjustment', reason: 'the direction of this cash transaction is unknown.' },
    ]);
  });

  it('reads everything the portal has without a month', async () => {
    expect(await bankFacts.read(api, 'x')).toMatchObject({
      from: '2021-01',
      balances: [{ points: [{ date: '2026-03-15', amount: '18250.75' }] }],
    });
    api.getEarliestAvailableDate.mockResolvedValue(null);
    expect((await bankFacts.read(api, 'x')).from).toBe('2000-01');
  });
});
