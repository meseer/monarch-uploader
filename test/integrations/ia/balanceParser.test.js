import { extractMoneyToken, parseBalancePage, parseMoney } from '../../../src/integrations/ia/source/balanceParser';

const nbsp = ' ';
const nnbsp = ' ';

/** Synthetic balance page; amounts are invented. */
function balancePage({
  total = '$300.00',
  split = [
    ['Regular', '$100.00'],
    ['Employer', '$200.00'],
  ],
  duplicate = total,
} = {}) {
  const splitTable =
    split.length === 0
      ? ''
      : `
    <table class="tableBlock withSpacing">
      <thead><tr><th>Contribution type</th><th>Balance</th></tr></thead>
      <tbody>${split.map(([label, amount]) => `<tr><td>${label}</td><td>${amount}</td></tr>`).join('')}</tbody>
    </table>
    <table class="tableBlock withSpacing">
      <thead><tr><th>Contribution type</th><th>Balance</th></tr></thead>
      <tbody>${split.map(([label, amount]) => `<tr><td>${label}</td><td>${amount}</td></tr>`).join('')}</tbody>
    </table>`;
  return `<div id="content"><div class="RC_reerDetailBlock"><div class="reerContainer"><div class="right">
    <table>
      <tr class="firstLine"><td>Balance on January 1:</td><td>$0.00</td></tr>
      <tr class="innerTable"><td>Fees:</td><td class="last-child">$0.00</td></tr>
      <tr class="lastLine"><td>Balance:</td><td class="last-child small-no-border clearfix">${total}
        <strong class="show-for-small-only right">${duplicate}</strong></td></tr>
    </table></div></div></div>${splitTable}</div>`;
}

describe('parseMoney', () => {
  it.each([
    ['$1,234.56', 1234.56],
    ['$0.00', 0],
    ['-$5.00', -5],
    ['$ 12.50', 12.5],
    [`1${nbsp}234,56${nbsp}$`, 1234.56],
    [`1${nnbsp}234,56 $`, 1234.56],
    ['1 234,56 $', 1234.56],
    ['999,99 $', 999.99],
    ['12,5 $', 12.5],
    ['1,234,567.89', 1234567.89],
    ['1.234.567,89', 1234567.89],
    ['+ $900.00', 900],
    ['(5.00)', -5],
  ])('parses %s', (text, expected) => {
    expect(parseMoney(text)).toBeCloseTo(expected, 2);
  });

  it.each(['', 'abc', '$', '--'])('throws on "%s"', (text) => {
    expect(() => parseMoney(text)).toThrow('could not read the amount');
  });
});

describe('extractMoneyToken', () => {
  it('finds the first amount in English and French text', () => {
    expect(parseMoney(extractMoneyToken('$1,234.56  $1,234.56'))).toBeCloseTo(1234.56, 2);
    expect(parseMoney(extractMoneyToken('999,99 $  999,99 $'))).toBeCloseTo(999.99, 2);
    expect(extractMoneyToken('no amount here')).toBeNull();
    expect(extractMoneyToken('')).toBeNull();
  });
});

describe('parseBalancePage', () => {
  it('reads the total and the contribution-type split from an English page', () => {
    const page = parseBalancePage(balancePage());
    expect(page.total).toBe(300);
    expect(page.subBalances).toEqual([
      { subKey: 'regular', subLabel: 'Regular', balance: 100 },
      { subKey: 'employer', subLabel: 'Employer', balance: 200 },
    ]);
  });

  it('reads a French page with the same keys', () => {
    const page = parseBalancePage(
      balancePage({
        total: '300,00 $',
        split: [
          ['Régulières', `100,00${nbsp}$`],
          ['Employeur', '200,00 $'],
        ],
      }),
    );
    expect(page.total).toBe(300);
    expect(page.subBalances.map((s) => [s.subKey, s.balance])).toEqual([
      ['regular', 100],
      ['employer', 200],
    ]);
  });

  it('ignores the small-screen duplicate of the total', () => {
    expect(parseBalancePage(balancePage({ total: '$1,000.00', duplicate: '$9,999.00' })).total).toBe(1000);
  });

  it('returns an empty split when the page has no contribution-type table', () => {
    const page = parseBalancePage(balancePage({ split: [] }));
    expect(page.total).toBe(300);
    expect(page.subBalances).toEqual([]);
  });

  it('throws a descriptive error when the layout is not recognised', () => {
    expect(() => parseBalancePage('<html><body>Please sign in</body></html>')).toThrow(
      /could not find the plan balance/,
    );
  });
});
