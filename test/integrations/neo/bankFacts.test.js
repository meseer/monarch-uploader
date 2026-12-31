import source from '../../../src/integrations/neo/source/accountSource';
import { useSource } from '../../helpers/accountSource';
import { useBankDay, withoutRaw } from '../../helpers/bankFacts';

const bankFacts = useSource(source);
const row = (over = {}) => ({
  id: 'n-1',
  status: 'CONFIRMED',
  type: 'DEBIT',
  amountCents: 412,
  description: 'CAFE',
  authorizationProcessedAt: '2026-03-02T18:00:00Z',
  completedAt: '2026-03-03T18:00:00Z',
  ...over,
});

describe('Neo for Fistful', () => {
  useBankDay('2026-03-15T12:00:00');

  let rows;
  let api;
  beforeEach(() => {
    rows = [];
    api = {
      getTransactions: vi.fn(async () => rows),
      getBalance: vi.fn(async () => ({ currentBalance: 20 })),
      getCreditLimit: vi.fn(async () => 500),
    };
  });
  const readOne = async (over) => {
    rows = [row(over)];
    return withoutRaw((await bankFacts.read(api, 'a', '2026-03')).transactions[0]);
  };

  it('describes the account', async () => {
    const known = { accountSubtype: 'savings', category: 'HISA' };
    expect(await bankFacts.describeAccount(api, 'a', 'Savings (0004)', known)).toEqual({
      institution: 'neo',
      number: 'a',
      name: 'Savings (0004)',
      type: 'savings',
      bankType: 'HISA',
      currency: 'CAD',
      last4: '0004',
    });
    expect(await bankFacts.describeAccount(api, 'a', 'New')).toMatchObject({ type: 'other' });
  });

  it('reads cents without rounding them', async () => {
    expect(await readOne()).toEqual({
      id: 'n-1',
      idFrom: 'bank',
      status: 'posted',
      date: '2026-03-02',
      settled: '2026-03-03',
      kind: 'purchase',
      amount: { amount: '-4.12', currency: 'CAD' },
      description: 'CAFE',
    });
    expect((await readOne({ amountCents: 5 })).amount.amount).toBe('-0.05');
    expect(await readOne({ authorizationProcessedAt: null, description: '' })).toMatchObject({
      date: '2026-03-03',
      description: 'Transaction',
    });
    expect(await readOne({ completedAt: null })).not.toHaveProperty('settled');
  });

  it.each([
    ['Interest', 'CREDIT', 'interest'],
    ['Cashback', 'CREDIT', 'reward'],
    ['Late fee', 'DEBIT', 'fee'],
    ['Payment', 'CREDIT', 'card_payment'],
    ['Deposit', 'CREDIT', 'transfer'],
    ['CAFE', 'CREDIT', 'refund'],
  ])('knows %s', async (description, type, kind) => {
    expect((await readOne({ description, type })).kind).toBe(kind);
  });

  it('reads a cash account with money as plus', async () => {
    api.getCreditLimit.mockResolvedValue(null);
    expect((await readOne({ description: 'Payment' })).kind).toBe('payment');
    expect((await readOne({ description: 'SAM', type: 'CREDIT' })).kind).toBe('transfer');
    expect((await bankFacts.read(api, 'a', '2026-03')).balances[0].points[0].amount).toBe('20');
  });

  it('leaves out what was declined', async () => {
    rows = [row(), row({ id: 'n-2', status: 'DECLINED' })];
    const facts = await bankFacts.read(api, 'a', '2026-03');
    expect(facts).toMatchObject({ from: '2026-03', complete: true, skipped: [] });
    expect(facts.transactions).toHaveLength(1);
    expect(facts.balances[0].points).toEqual([{ date: '2026-03-15', amount: '-20', limit: '500' }]);
  });
});
