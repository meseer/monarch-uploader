import { toMonarchRow } from '../../../src/services/migration/monarchRows';
import { monarchRow } from '../../helpers/monarchHistory';

const investment = { type: 'investment', currency: 'CAD' };
const card = { type: 'credit_card', currency: 'CAD' };
const tagged = (...names) => ({ tags: names.map((name, id) => ({ id: String(id), name, color: null })) });
const read = (account, over) => toMonarchRow(monarchRow('t', over), account).row;

describe('the currency of an investment account', () => {
  it('is the one of the tag, because the amount is in it', () => {
    expect(read(investment, { amount: 4.5, ...tagged('Trip', 'USD') }).amount).toEqual({
      amount: '4.5',
      currency: 'USD',
    });
  });

  it.each([
    ['BUY 20 XYZ (LMT @ 10.01, Filled)\nAmount in USD', -1200.2],
    ['Withdrawn\nTotal: 1,200.2 USD', -1200.2],
    ['Something\nTotal USD$1200.2', -1200.2],
  ])('comes from the notes when there was no tag yet: %s', (notes, amount) => {
    expect(read(investment, { notes, amount }).amount).toEqual({ amount: '-1200.2', currency: 'USD' });
  });

  it('is what the notes say when a tag is left from before', () => {
    const notes = 'Dividend on XYZ: CAD$12.3\nWithholding tax: USD$2';
    expect(read(investment, { amount: 12.3, notes, ...tagged('USD') }).amount.currency).toBe('CAD');
  });

  it.each([
    ['nothing tells', {}],
    ['two tags disagree', tagged('USD', 'EUR')],
    ['a tag is no currency', tagged('QQQ')],
    ['the notes are about another amount', { notes: 'Total: 5 USD' }],
  ])("is the account's when %s", (_why, over) => {
    expect(read(investment, over).amount.currency).toBe('CAD');
  });
});

describe('the direction of a trade', () => {
  it.each([
    ['DIY_BUY:LIMIT_ORDER:XYZ', '-250.5', 'buy'],
    ['MANAGED_SELL::XYZ', '250.5', 'sell'],
  ])('is out for a purchase and in for a sale: %s', (plaidName, amount, kind) => {
    const row = read(investment, { plaidName, amount: 250.5, notes: 'Filled 5\nTotal USD$250.5' });
    expect(row).toMatchObject({ kind, amount: { amount, currency: 'USD' } });
  });

  it('counts what an order cost to place', () => {
    const notes = 'Buy 10 AAA at market \nFilled 10 @ 5.5, fees: 4.95 USD\nTotal: 55.000000001 USD';
    expect(read(investment, { amount: 55, notes })).toMatchObject({
      kind: 'buy',
      amount: { amount: '-59.95', currency: 'USD' },
      fees: [{ amount: '-4.95', currency: 'USD', name: 'Commission' }],
    });
    const sold = read(investment, { amount: -55, notes: notes.replace('Buy', 'Sell').replace('4.95', '0') });
    expect(sold.amount.amount).toBe('55');
    expect(sold).not.toHaveProperty('fees');
  });

  it('stays when it was right', () => {
    const notes = 'UNITS\nFilled 2 @ 10.5, fees: 0 CAD\nTotal: 21 CAD';
    expect(read(investment, { amount: -21, notes }).amount.amount).toBe('-21');
  });
});

describe('a currency exchange', () => {
  it.each([
    ['Sold 100 USD @ 1.38', 138, '-100', '-138'],
    ['Bought 100 USD @ 0.7246', -138, '100', '138'],
  ])('counts the other currency, like the institution does: %s', (notes, amount, moved, original) => {
    expect(read(investment, { notes, amount, ...tagged('USD') })).toMatchObject({
      amount: { amount: moved, currency: 'USD' },
      original: { amount: original, currency: 'CAD' },
    });
  });

  it('is not every line that looks like one', () => {
    expect(read(investment, { notes: 'Bought 100 USD @ 45', amount: -12 })).not.toHaveProperty('original');
  });
});

describe('any other account', () => {
  it.each([
    ['Hosting\nAmount: 20 USD (rate: 1.4)', { amount: '-20', currency: 'USD', rate: '1.4' }],
    ['PURCHASE / 1\n99.77 USD @ 1.3622\nExchange fee: 2 CAD', { amount: '-99.77', currency: 'USD', rate: '1.3622' }],
    ['99.77 USD @ pending', { amount: '-99.77', currency: 'USD' }],
  ])('keeps its own currency, and what the shop charged: %s', (notes, original) => {
    const row = read(card, { amount: -28, notes, ...tagged('USD') });
    expect(row).toMatchObject({ amount: { amount: '-28', currency: 'CAD' } });
    expect(row.original).toEqual(original);
  });

  it.each([
    ['only a tag', tagged('USD')],
    ['a part of a split', { notes: 'Amount: 20 USD (rate: 1.4)', isSplitTransaction: true }],
    ['its own currency', { notes: 'Amount: 20 CAD (rate: 1)' }],
  ])('has no other amount with %s', (_why, over) => {
    const row = read(card, over);
    expect(row.amount.currency).toBe('CAD');
    expect(row).not.toHaveProperty('original');
  });
});
