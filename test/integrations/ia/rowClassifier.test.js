import { classifyRow, isFundRow } from '../../../src/integrations/ia/sinks/monarch/rowClassifier';

const cash = (typeLabel, amount = 100) => ({
  date: '2025-01-15',
  typeLabel,
  amount,
  accountLabel: 'Regular account',
  subKey: 'regular',
  unitValue: 0,
  option: 'Transitory Account',
  units: 0,
});
const fund = (typeLabel, amount = 60, units = 3) => ({
  date: '2025-01-15',
  typeLabel,
  amount,
  accountLabel: 'Regular account',
  subKey: 'regular',
  unitValue: 20,
  option: 'Fund 1',
  units,
});

describe('classifyRow — observed shapes', () => {
  it('maps a cash contribution to a positive Transfer (English and French)', () => {
    ['Contribution', 'Cotisation'].forEach((label) => {
      expect(classifyRow(cash(label))).toEqual({ kind: 'transfer-in', category: 'Transfer', sign: 1 });
    });
  });

  it('maps fund purchases to a negative Buy, whatever the label word order', () => {
    ['Contribution investment', 'Investissement cotisation'].forEach((label) => {
      expect(classifyRow(fund(label))).toEqual({ kind: 'buy', category: 'Buy', sign: -1 });
    });
  });

  it('tells cash rows from fund rows by units, not by label', () => {
    expect(isFundRow(cash('Anything'))).toBe(false);
    expect(isFundRow(fund('Anything'))).toBe(true);
    expect(isFundRow({ units: 0, unitValue: 5 })).toBe(true);
  });
});

describe('classifyRow — educated guesses for outflows', () => {
  it('treats negative units on a fund row as a Sell', () => {
    expect(classifyRow(fund('Withdrawal investment', 60, -3))).toEqual({ kind: 'sell', category: 'Sell', sign: 1 });
  });

  it('treats a fund row with an outflow label as a Sell even when the numbers are positive', () => {
    ['Withdrawal investment', 'Investissement retrait', 'Redemption', 'Rachat de parts'].forEach((label) => {
      expect(classifyRow(fund(label)).kind).toBe('sell');
    });
  });

  it('treats a cash row with an outflow label as a negative Transfer', () => {
    ['Withdrawal', 'Retrait', 'Transfer out', 'Transfert sortant'].forEach((label) => {
      expect(classifyRow(cash(label))).toEqual({ kind: 'transfer-out', category: 'Transfer', sign: -1 });
    });
  });

  it('treats a negative cash amount as an outflow', () => {
    expect(classifyRow(cash('Refund', -100)).kind).toBe('transfer-out');
    expect(classifyRow(cash('Unknown', -100)).kind).toBe('transfer-out');
  });

  it('maps fee cash rows to Financial Fees', () => {
    ['Fees', 'Frais', 'Administration fee'].forEach((label) => {
      expect(classifyRow(cash(label))).toEqual({ kind: 'fee', category: 'Financial Fees', sign: -1 });
    });
  });

  it('maps fee fund rows to Sell (the cash row carries the fee)', () => {
    expect(classifyRow(fund('Fees investment', 5, 0.25)).kind).toBe('sell');
  });

  it('maps cash inflows with other inflow labels to Transfer in', () => {
    ['Transfer in', 'Transfert entrant', 'Deposit', 'Dépôt'].forEach((label) => {
      expect(classifyRow(cash(label)).kind).toBe('transfer-in');
    });
  });
});

describe('classifyRow — skipped, never guessed', () => {
  it('skips a cash row with no evidence of its direction', () => {
    expect(classifyRow(cash('Adjustment'))).toEqual({ skip: 'the direction of this cash transaction is unknown' });
  });

  it('skips rows whose signals disagree', () => {
    expect(classifyRow(cash('Contribution', -100))).toEqual({
      skip: 'the amount and the transaction type disagree about the direction',
    });
    expect(classifyRow(cash('Contribution withdrawal'))).toEqual({ skip: 'the transaction type is ambiguous' });
  });

  it('skips zero-amount rows', () => {
    expect(classifyRow(cash('Contribution', 0))).toEqual({ skip: 'the amount is zero' });
  });
});
