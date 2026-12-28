import {
  balancesByMonth,
  balanceToday,
  negate,
  toDecimal,
  toWords,
  withIds,
} from '../../../src/services/fistfulUploads/bankFacts';

describe('bank facts', () => {
  it.each([
    [12.3, '12.3'],
    ['12.30', '12.3'],
    ['-0.00', '0'],
    ['1,234.50', '1234.5'],
    [0.0000001, '0.0000001'],
    ['007', '7'],
    [-5, '-5'],
    ['', undefined],
    [null, undefined],
    ['n/a', undefined],
    [NaN, undefined],
  ])('spells %s as %s', (value, text) => expect(toDecimal(value)).toBe(text));

  it('turns an amount around', () => expect(['5', '-5', '0'].map(negate)).toEqual(['-5', '5', '0']));

  it('keeps words as they are, and knows empty ones', () => {
    expect([' A  B ', '', '  ', null, 5].map(toWords)).toEqual(['A  B', undefined, undefined, undefined, '5']);
    expect(toWords('x'.repeat(600))).toHaveLength(500);
  });

  const row = (over = {}) => ({ status: 'posted', date: '2026-03-01', kind: 'purchase', description: 'Cafe', ...over });

  it("keeps the institution's ids, and tells two rows with the same one apart", async () => {
    const rows = await withIds([row({ id: 'a' }), row({ id: 'a' }), row({ id: 'b' })]);
    expect(rows.map(({ id, idFrom }) => [id, idFrom])).toEqual([
      ['a', 'bank'],
      ['a#2', 'bank'],
      ['b', 'bank'],
    ]);
  });

  it('tells rows apart by the security they are about', async () => {
    const about = (security, quantity) => row({ securities: [{ security, ...(quantity ? { quantity } : {}) }] });
    const rows = await withIds([
      about({ id: 'x' }),
      about({ symbol: 'A' }, '1'),
      about({ symbol: 'A' }, '2'),
      about({ name: 'Fund' }),
      about({}),
      row({ amount: { amount: '1', currency: 'CAD' } }),
    ]);
    expect(new Set(rows.map(({ id }) => id)).size).toBe(6);
  });

  it('makes the same id every time, whether or not the row has settled, and two for two equal rows', async () => {
    const [first, second] = await withIds([row(), row()]);
    const [again] = await withIds([row({ status: 'pending', description: ' cafe ' })]);
    expect(first.idFrom).toBe('made');
    expect(again.id).toBe(first.id);
    expect(second.id).not.toBe(first.id);
  });

  it('goes by what stays the same, where the wording can change', async () => {
    const [first, second] = await withIds([row({ looks: 'x' }), row({ looks: 'x', description: 'Other' })]);
    const [again] = await withIds([row({ looks: 'x', description: 'Final' })]);
    expect(again.id).toBe(first.id);
    expect(second.id).not.toBe(first.id);
    expect(first).not.toHaveProperty('looks');
  });

  it('puts daily balances into whole months, the later one of a day', () => {
    const days = [
      { date: '2026-04-01', amount: '3' },
      { date: '2026-03-01', amount: '1' },
      { date: '2026-03-02' },
      { date: '2026-03-01', amount: '2' },
    ];
    expect(balancesByMonth(days, 'USD')).toEqual([
      { what: 'balances', period: '2026-03', currency: 'USD', points: [{ date: '2026-03-01', amount: '2' }] },
      { what: 'balances', period: '2026-04', currency: 'USD', points: [{ date: '2026-04-01', amount: '3' }] },
    ]);
    expect(balanceToday(undefined)).toEqual([]);
  });
});
