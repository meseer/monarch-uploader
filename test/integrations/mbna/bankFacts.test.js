import source from '../../../src/integrations/mbna/source/accountSource';
import { useSource } from '../../helpers/accountSource';
import { useBankDay, withoutRaw } from '../../helpers/bankFacts';

const bankFacts = useSource(source);
const purchase = (over = {}) => ({
  transactionDate: '2026-03-02',
  postingDate: '2026-03-03',
  amount: 12.3,
  description: 'BOOKSHOP*AB12',
  referenceNumber: 'ref-1',
  cardHolderName: 'SAM MAPLE',
  endingIn: '1234',
  ...over,
});

describe('MBNA for Fistful', () => {
  useBankDay('2026-03-15T12:00:00');

  let list;
  let api;
  beforeEach(() => {
    list = { allSettled: [], allPending: [], statements: [], complete: true };
    api = {
      getTransactions: vi.fn(async () => ({
        ...list,
        currentCycle: { settled: list.allSettled, pending: list.allPending },
      })),
      getBalance: vi.fn(async () => ({ currentBalance: 50.5, creditLimit: 1000 })),
    };
  });
  const read = () => bankFacts.read(api, 'acc', '2026-03');
  const readOne = async (over) => {
    list = { ...list, allSettled: [purchase(over)] };
    return withoutRaw((await read()).transactions[0]);
  };

  it('describes the card', async () => {
    const known = { endingIn: '1234', cardName: 'World Elite' };
    expect(await bankFacts.describeAccount(api, 'acc', 'x', known)).toEqual({
      institution: 'mbna',
      number: 'acc',
      name: 'World Elite',
      type: 'credit_card',
      currency: 'CAD',
      last4: '1234',
    });
    expect(await bankFacts.describeAccount(api, 'acc', 'Card')).toMatchObject({ name: 'Card' });
  });

  it('says what was spent as minus', async () => {
    expect(await readOne()).toEqual({
      id: 'ref-1',
      idFrom: 'bank',
      matchKeys: ['2026-03-02|BOOKSHOP|12.3|1234'],
      status: 'posted',
      date: '2026-03-02',
      settled: '2026-03-03',
      kind: 'purchase',
      amount: { amount: '-12.3', currency: 'CAD' },
      description: 'BOOKSHOP*AB12',
      party: { name: 'BOOKSHOP' },
      card: { holder: 'SAM MAPLE', last4: '1234' },
    });
  });

  it.each([
    ['PAYMENT', -100, 'card_payment'],
    ['CASH INTEREST', 3, 'interest'],
    ['ANNUAL FEE', 120, 'fee'],
    ['BOOKSHOP', -5, 'refund'],
  ])('knows %s', async (description, amount, kind) => {
    expect(await readOne({ description, amount, cardHolderName: '' })).toMatchObject({ kind });
  });

  it('finds the posted version of a pending purchase, whatever follows the asterisk', async () => {
    const pending = purchase({ description: 'BOOKSHOP*PEND', referenceNumber: 'TEMP', postingDate: undefined });
    list = { ...list, allSettled: [purchase()], allPending: [pending] };
    const [posted, waiting] = (await read()).transactions;
    expect(waiting).toMatchObject({ status: 'pending', idFrom: 'made', matchKeys: posted.matchKeys });
    expect(waiting).not.toHaveProperty('settled');
  });

  it('gives what was owed when statements closed, and today', async () => {
    list.statements = [
      { closingDate: '2026-02-20', statementBalance: 40, raw: { creditLimit: 900 } },
      { closingDate: '2026-01-20', statementBalance: null },
      { closingDate: '2026-03-15', statementBalance: 1 },
    ];
    list.statements.forEach((statement) => Object.assign(statement, { transactions: [] }));
    expect((await bankFacts.read(api, 'acc', '2026-01')).balances.map(({ points }) => points[0])).toEqual([
      { date: '2026-02-20', amount: '-40', limit: '900' },
      { date: '2026-03-15', amount: '-50.5', limit: '1000' },
    ]);
  });

  it('tells what it could not read', async () => {
    list = { ...list, allSettled: [purchase(), purchase({ amount: undefined })], complete: false };
    expect(await read()).toMatchObject({
      from: '2026-03',
      complete: false,
      skipped: [{ date: '2026-03-02', reason: 'It has no date, amount or description.' }],
    });
    list = { ...list, allSettled: [] };
    api.getBalance.mockResolvedValue({ currentBalance: null });
    expect(await read()).toMatchObject({ balances: [] });
  });
});
