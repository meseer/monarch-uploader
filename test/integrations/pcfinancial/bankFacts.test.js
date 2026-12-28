import bankFacts from '../../../src/integrations/pcfinancial/sinks/fistful/bankFacts';
import { useBankDay, withoutRaw } from '../../helpers/bankFacts';

const purchase = (over = {}) => ({
  transactionId: 't-1',
  postedDate: '2026-03-03',
  transactionTimestamp: '2026-03-03T03:20:00Z',
  debitCredit: 'DEBIT',
  merchantName: 'BISTRO',
  description: 'BISTRO TORONTO',
  merchantCategoryCode: '5812',
  merchantCategoryGroupLabel: 'Restaurants',
  authorizationCode: 'A77',
  maskedCardNumber: '************0003',
  transactionType: 'PURCHASE',
  signedFinalAmount: 60,
  ...over,
});

describe('PC Financial for Fistful', () => {
  useBankDay('2026-03-15T12:00:00');

  let posted;
  let pending;
  let api;
  beforeEach(() => {
    posted = { transactions: [], unsettled: [], invalid: [] };
    pending = { transactions: [], invalid: [] };
    api = {
      getAccountOpenedDate: vi.fn(async () => '2024-02-01'),
      getPostedTransactions: vi.fn(async () => posted),
      getPendingTransactions: vi.fn(async () => pending),
      getBalance: vi.fn(async () => ({ currentBalance: 69 })),
      getCreditLimit: vi.fn(async () => 3000),
      isCreditCard: vi.fn(async () => true),
    };
  });
  const read = () => bankFacts.read(api, 'p1', '2026-03');
  const readOne = async (over) => {
    posted = { ...posted, transactions: [purchase(over)] };
    return withoutRaw((await read()).transactions[0]);
  };

  it('describes a card and a cash account', async () => {
    const card = { accountType: 'credit', endingIn: '0003', productType: 'WORLD_ELITE' };
    expect(await bankFacts.describeAccount(api, 'p1', 'PC card', card)).toEqual({
      institution: 'pcfinancial',
      number: 'p1',
      name: 'PC card',
      type: 'credit_card',
      bankType: 'WORLD_ELITE',
      currency: 'CAD',
      last4: '0003',
      opened: '2024-02-01',
    });
    api.getAccountOpenedDate.mockResolvedValue(null);
    const cash = await bankFacts.describeAccount(api, 'p2', 'Money', { accountType: 'depository' });
    expect(cash).toEqual({
      institution: 'pcfinancial',
      number: 'p2',
      name: 'Money',
      type: 'chequing',
      currency: 'CAD',
    });
  });

  it('reads a purchase on the day it was in Canada', async () => {
    expect(await readOne()).toEqual({
      id: 't-1',
      idFrom: 'bank',
      matchKeys: ['auth|A77|2026-03-02|DEBIT', 'auth|A77|2026-03-01|DEBIT', 'auth|A77|2026-03-03|DEBIT'],
      status: 'posted',
      date: '2026-03-02',
      settled: '2026-03-03',
      kind: 'purchase',
      bankType: 'PURCHASE',
      amount: { amount: '-60', currency: 'CAD' },
      description: 'BISTRO TORONTO',
      party: { name: 'BISTRO' },
      bankCategory: { code: '5812', name: 'Restaurants' },
      card: { last4: '0003' },
    });
  });

  const plain = { merchantCategoryCode: '', merchantName: '', transactionType: '', authorizationCode: '' };
  it.each([
    [{ description: 'INTEREST CHARGE' }, 'interest'],
    [{ description: 'ANNUAL FEE' }, 'fee'],
    [{ description: 'CASH ADVANCE' }, 'cash'],
    [{ description: 'PAYMENT RECEIVED', debitCredit: 'CREDIT' }, 'card_payment'],
    [{ description: 'SOMETHING' }, 'purchase'],
    [{ description: 'SOMETHING', debitCredit: 'CREDIT' }, 'refund'],
  ])('knows a row of a card by its words: %j', async (over, kind) => {
    expect((await readOne({ ...plain, ...over })).kind).toBe(kind);
  });

  it.each([
    [{ description: 'PAYMENT' }, 'payment'],
    [{ description: 'SENT TO SAM' }, 'transfer'],
    [{ merchantCategoryCode: '1', debitCredit: 'CREDIT', signedFinalAmount: -5 }, 'refund'],
  ])('and one of a cash account: %j', async (over, kind) => {
    api.getCreditLimit.mockResolvedValue(null);
    api.isCreditCard.mockResolvedValue(false);
    const row = await readOne({ ...plain, ...over });
    expect(row.kind).toBe(kind);
    expect(row.amount.amount.startsWith('-')).toBe(over.debitCredit !== 'CREDIT');
  });

  it('counts a purchase once while it moves from pending to posted', async () => {
    posted.unsettled = [purchase()];
    pending.transactions = [purchase({ transactionId: 'A77' }), purchase({ authorizationCode: 'B88' })];
    const rows = (await read()).transactions;
    expect(rows.map(({ status, idFrom }) => [status, idFrom])).toEqual([
      ['pending', 'made'],
      ['pending', 'made'],
    ]);
    expect(rows[1].matchKeys[0]).toBe('auth|B88|2026-03-02|DEBIT');
  });

  it('gives what is owed as minus, and money that is there as plus', async () => {
    expect((await read()).balances[0].points).toEqual([{ date: '2026-03-15', amount: '-69', limit: '3000' }]);
    // A card without a limit is still a card
    api.getCreditLimit.mockResolvedValue(null);
    expect((await read()).balances[0].points).toEqual([{ date: '2026-03-15', amount: '-69' }]);
    api.isCreditCard.mockResolvedValue(false);
    expect((await read()).balances[0].points).toEqual([{ date: '2026-03-15', amount: '69' }]);
  });

  it('reads everything since the account was opened, and tells what it could not read', async () => {
    posted.invalid = [{ date: '2026-03-01', description: 'ODD', reasons: ['No amount', 'No type'] }];
    pending.invalid = [{ reasons: [] }];
    expect(await bankFacts.read(api, 'p1')).toMatchObject({
      from: '2024-02',
      skipped: [{ date: '2026-03-01', description: 'ODD', reason: 'No amount. No type' }, { reason: 'Unreadable.' }],
    });
    api.getAccountOpenedDate.mockResolvedValue(null);
    expect((await bankFacts.read(api, 'p1')).from).toBe('1998-01');
  });
});
