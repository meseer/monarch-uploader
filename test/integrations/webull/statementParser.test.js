import { describe, it, expect } from 'vitest';
import {
  consolidateMonthlyCheckpoints,
  parseLongDate,
  parseStatementNumber,
  parseStatementPages,
  resolveShortDate,
} from '../../../src/integrations/webull/source/statementParser';

/** Helper to construct a PdfRow from `[x, text]` tuples. */
const row = (y, ...cells) => ({
  y,
  items: cells.map(([x, text]) => ({ x, y, text })),
});

describe('webull statementParser helpers', () => {
  it('parses currency numbers including parenthesized negatives', () => {
    expect(parseStatementNumber('1,234.56')).toBe(1234.56);
    expect(parseStatementNumber('(0.75)')).toBe(-0.75);
    expect(parseStatementNumber('-$42.10')).toBe(-42.1);
    expect(parseStatementNumber('N/A')).toBeNull();
    expect(parseStatementNumber('')).toBeNull();
  });

  it('parses long English dates', () => {
    expect(parseLongDate('For the period ending April 30, 2026')).toBe('2026-04-30');
    expect(parseLongDate('As of January 31, 2026')).toBe('2026-01-31');
    expect(parseLongDate('No date here')).toBeNull();
  });

  it('resolves legacy MM-DD and redesigned DD Mon dates with year rollover', () => {
    expect(resolveShortDate('03-09', '2026-03-31')).toBe('2026-03-09');
    expect(resolveShortDate('02 Nov', '2026-11-30')).toBe('2026-11-02');
    expect(resolveShortDate('29 Dec', '2026-01-31')).toBe('2025-12-29');
    expect(resolveShortDate('bad', '2026-03-31')).toBeNull();
  });
});

describe('webull statementParser Format A (Legacy CIIS)', () => {
  const legacyCadPages = [
    [
      row(763, [387, 'Client Statement']),
      row(743, [387, 'For the Period Ending']),
      row(732, [387, 'March 31, 2026']),
      row(506, [238, 'ACCOUNT SUMMARY']),
      row(
        417,
        [45, '100-20030-1-9'],
        [112, 'Cash - CAD'],
        [264, '500.00'],
        [347, '600.00'],
        [434, '400.00'],
        [510, '1,000.00'],
      ),
      row(374, [237, 'ACCOUNT HOLDINGS']),
      row(32, [
        103,
        'Current month end exchange rate: $1.00 USD = $1.4000 CAD Previous month end exchange rate: $1.00 USD = $1.3500 CAD',
      ]),
    ],
    [
      row(628, [207, 'DETAILS OF ACCOUNT ACTIVITY']),
      row(548, [240, 'Opening Balance'], [506, '500.00']),
      row(
        533,
        [45, '03-01'],
        [77, '03-01'],
        [128, 'INT'],
        [208, '0'],
        [240, 'Credit Interest 202602'],
        [379, '0.00'],
        [527, '1.25'],
      ),
      row(
        518,
        [45, '03-05'],
        [77, '03-05'],
        [128, 'TFI'],
        [208, '0'],
        [240, 'Transfer In'],
        [379, '0.00'],
        [510, '500.00'],
      ),
      row(
        504,
        [45, '03-10'],
        [77, '03-11'],
        [128, 'Bought'],
        [199, '10'],
        [240, 'ACME CORP'],
        [379, '40.00'],
        [433, '400.00'],
      ),
      row(493, [240, '- AVG. PRICE']),
      row(449, [240, 'Total Closing Balance'], [506, '601.25']),
      row(404, [180, 'TRADES TO SETTLE AFTER March 31, 2026']),
      row(
        360,
        [45, '03-31'],
        [77, '04-01'],
        [128, 'Bought'],
        [212, '5'],
        [255, 'PENDING CO'],
        [379, '10.00'],
        [433, '50.00'],
      ),
    ],
  ];

  const legacyUsdPages = [
    [
      row(763, [387, 'Client Statement']),
      row(732, [387, 'March 31, 2026']),
      row(506, [238, 'ACCOUNT SUMMARY']),
      row(
        417,
        [45, '100-20030-1-9'],
        [112, 'Cash - USD'],
        [281, '0.00'],
        [359, '24.90'],
        [424, '175.10'],
        [500, '200.00'],
      ),
      row(32, [
        103,
        'Current month end exchange rate: $1.00 CAD = $0.7143 USD Previous month end exchange rate: $1.00 CAD = $0.7400 USD',
      ]),
    ],
    [
      row(628, [207, 'DETAILS OF ACCOUNT ACTIVITY']),
      row(
        533,
        [45, '03-02'],
        [77, '03-02'],
        [128, 'TFR'],
        [208, '0'],
        [240, 'Account Transfer from'],
        [379, '0.00'],
        [522, '25.00'],
      ),
      row(522, [240, 'BROKER A']),
      row(
        508,
        [45, '03-04'],
        [77, '03-04'],
        [128, 'TFR'],
        [208, '0'],
        [240, 'Fee Adjustment'],
        [379, '0.00'],
        [450, '0.10'],
      ),
      row(490, [240, 'Total Closing Balance'], [520, '24.90']),
    ],
  ];

  it('extracts CAD/USD balances, FX rates, Debited vs Credited signs, and skips post-closing trades', () => {
    const cad = parseStatementPages(legacyCadPages, '1002003019');
    expect(cad).not.toBeNull();
    expect(cad.format).toBe('legacy');
    expect(cad.periodEndDate).toBe('2026-03-31');
    expect(cad.currency).toBe('CAD');
    expect(cad.totalValueNative).toBe(1000);
    expect(cad.fxRateUsdToCad).toBe(1.4);
    expect(cad.activities).toHaveLength(3);
    expect(cad.activities[0]).toMatchObject({
      tradeDate: '2026-03-01',
      activity: 'INT',
      amount: 1.25,
      currency: 'CAD',
    });
    expect(cad.activities[2]).toMatchObject({
      tradeDate: '2026-03-10',
      activity: 'Bought',
      description: 'ACME CORP - AVG. PRICE',
      amount: -400,
    });

    const usd = parseStatementPages(legacyUsdPages, '1002003019');
    expect(usd.currency).toBe('USD');
    expect(usd.totalValueNative).toBe(200);
    expect(usd.activities).toEqual([
      expect.objectContaining({
        tradeDate: '2026-03-02',
        activity: 'TFR',
        description: 'Account Transfer from BROKER A',
        amount: 25,
        currency: 'USD',
      }),
      expect.objectContaining({
        tradeDate: '2026-03-04',
        activity: 'TFR',
        description: 'Fee Adjustment',
        amount: -0.1,
        currency: 'USD',
      }),
    ]);

    const checkpoints = consolidateMonthlyCheckpoints([cad, usd]);
    expect(checkpoints).toEqual([{ date: '2026-03-31', amount: 1280 }]);
  });
});

describe('webull statementParser Format B (Redesigned Unified)', () => {
  const redesignedPages = [
    [
      row(449, [52, 'We are thrilled to unveil the refreshed design of your client statement.']),
      row(750, [406, 'Portfolio Statement']),
      row(724, [406, 'As of September 30, 2026']),
      row(612, [72, 'P'], [81, 'ortf'], [107, 'olio Summar'], [198, 'y']),
      row(559, [47, 'Cash'], [151, 'CAD'], [256, '1002003019'], [424, '900.00'], [528, '1,000.00']),
      row(544, [47, 'Cash'], [151, 'USD*'], [256, '1002003019'], [419, '450.00'], [524, '500.00']),
      row(535, [47, 'TFSA'], [151, 'CAD'], [256, '9998887776'], [424, '50.00'], [528, '50.00']),
      row(528, [47, 'Total'], [414, '1,580.00'], [511, '1,750.00']),
      row(514, [
        47,
        'Total amounts for Portfolio Summary and Portfolio Asset Allocation are stated in Canadian dollars.',
      ]),
      row(
        504,
        [47, 'Curr'],
        [61, 'en'],
        [69, 't period: USD 1.00 = CAD 1.4000, CAD 1.00 = USD 0.7143; Previous period: USD 1.00 = CAD 1.3800'],
      ),
      row(437, [69, 'Asset Allocation']),
    ],
    [
      row(682, [47, 'Cash Account CAD/USD Summary cont. - 1002003019']),
      row(645, [68, 'Activities - CAD']),
      row(
        579,
        [47, '01 Sep'],
        [98, '01 Sep'],
        [149, 'In'],
        [156, 't'],
        [159, 'er'],
        [166, 'es'],
        [174, 't'],
        [211, 'Cr'],
        [219, 'edit In'],
        [242, 'terest 202608'],
        [430, '0.00'],
        [481, '0.00'],
        [549, '2.10'],
      ),
      row(
        564,
        [47, '05 Sep'],
        [98, '05 Sep'],
        [149, 'F'],
        [153, 'ee'],
        [211, 'Acc'],
        [224, 'ount fee - Sep'],
        [430, '0.00'],
        [481, '0.00'],
        [543, '(0.70)'],
      ),
      row(534, [211, 'Closing Cash Balance'], [532, '1,001.40']),
      row(484, [68, 'Activities - USD']),
      row(
        403,
        [47, '25 Sep'],
        [98, '25 Sep'],
        [149, 'Dividend'],
        [211, 'DIV - SAMPLE'],
        [257, ' ETF'],
        [414, '100.00'],
        [539, '42.50'],
      ),
      row(388, [211, 'Closing Cash Balance'], [539, '42.50']),
      // Another account on the same PDF should be filtered out when accountId is supplied.
      row(300, [47, 'TFSA Account CAD/USD Summary - 9998887776']),
      row(280, [68, 'Activities - CAD']),
      row(
        260,
        [47, '10 Sep'],
        [98, '10 Sep'],
        [149, 'Interest'],
        [211, 'Other Account Interest'],
        [430, '0.00'],
        [481, '0.00'],
        [549, '9.99'],
      ),
    ],
  ];

  it('merges kerning fragments, isolates target account, and computes consolidated CAD checkpoint', () => {
    const parsed = parseStatementPages(redesignedPages, '1002003019');
    expect(parsed).not.toBeNull();
    expect(parsed.format).toBe('redesigned');
    expect(parsed.periodEndDate).toBe('2026-09-30');
    expect(parsed.fxRateUsdToCad).toBe(1.4);
    expect(parsed.totalValueCad).toBe(1700); // 1000 CAD + 500 USD * 1.40 (excluding TFSA 9998887776)
    expect(parsed.activities).toEqual([
      expect.objectContaining({
        tradeDate: '2026-09-01',
        activity: 'Interest',
        description: 'Credit Interest 202608',
        amount: 2.1,
        currency: 'CAD',
      }),
      expect.objectContaining({
        tradeDate: '2026-09-05',
        activity: 'Fee',
        description: 'Account fee - Sep',
        amount: -0.7,
        currency: 'CAD',
      }),
      expect.objectContaining({
        tradeDate: '2026-09-25',
        activity: 'Dividend',
        description: 'DIV - SAMPLE ETF',
        amount: 42.5,
        currency: 'USD',
      }),
    ]);

    expect(consolidateMonthlyCheckpoints([parsed])).toEqual([{ date: '2026-09-30', amount: 1700 }]);
  });

  it('returns null for unrecognized PDF content', () => {
    expect(parseStatementPages([[row(500, [45, 'Unrelated document'])]])).toBeNull();
    expect(parseStatementPages([[row(500, [45, 'ACCOUNT SUMMARY'])]])).toBeNull();
    expect(
      parseStatementPages([
        [row(743, [387, 'For the Period Ending January 31, 2026']), row(506, [238, 'ACCOUNT SUMMARY'])],
      ]),
    ).toBeNull();
    expect(parseStatementPages([[row(500, [45, 'Portfolio Statement'])]])).toBeNull();
  });

  it('handles edge cases: invalid dates, Month End Portfolio Value fallback, multi-line Format B descriptions, and missing FX rates', () => {
    expect(parseLongDate('Notamonth 15, 2026')).toBeNull();
    expect(parseLongDate('January 40, 2026')).toBeNull();
    expect(resolveShortDate('03-09', 'invalid')).toBeNull();

    // Legacy fallback via Month End Portfolio Value + zero-amount in-kind row
    const legacyFallback = parseStatementPages([
      [
        row(763, [387, 'Client Statement']),
        row(743, [387, 'For the Period Ending January 31, 2026']),
        row(231, [45, 'Month End Portfolio Value'], [440, '250.00']),
        row(32, [103, 'Current month end exchange rate: N/A']),
      ],
      [
        row(628, [207, 'DETAILS OF ACCOUNT ACTIVITY']),
        row(
          533,
          [45, '01-13'],
          [77, '01-13'],
          [128, 'TFI'],
          [199, '10'],
          [240, 'In-kind'],
          [379, '0.00'],
          [450, '0.00'],
        ),
      ],
    ]);
    expect(legacyFallback.totalValueCad).toBe(250);
    expect(legacyFallback.fxRateUsdToCad).toBeNull();
    expect(legacyFallback.activities[0].amount).toBe(0);

    // Format B: CAD-only account + multi-line continuation description
    const cadOnly = parseStatementPages(
      [
        [
          row(750, [406, 'Portfolio Statement']),
          row(724, [406, 'As of June 30, 2026']),
          row(612, [72, 'Portfolio Summary']),
          row(559, [47, 'Cash'], [151, 'CAD'], [256, '1002003019'], [528, '750.00']),
          row(437, [69, 'Asset Allocation']),
        ],
        [
          row(645, [68, 'Activities - CAD']),
          row(579, [47, '05 Jun'], [98, '05 Jun'], [149, 'Transfer In'], [211, 'Line one'], [533, '100.00']),
          row(568, [211, 'Line two']),
          row(550, [211, 'Closing Cash Balance'], [533, '750.00']),
        ],
      ],
      '1002003019',
    );
    expect(cadOnly.totalValueCad).toBe(750);
    expect(cadOnly.activities[0].description).toBe('Line one Line two');

    // Format B: Total row fallback when no accountId & no CAD/USD rows
    const totalOnly = parseStatementPages([
      [
        row(750, [406, 'Portfolio Statement']),
        row(724, [406, 'As of July 31, 2026']),
        row(612, [72, 'Portfolio Summary']),
        row(528, [47, 'Total'], [511, '999.50']),
        row(437, [69, 'Asset Allocation']),
      ],
    ]);
    expect(totalOnly.totalValueCad).toBe(999.5);

    // Format B: USD present without FX rate and no activities returns null (triggers format-change warning)
    const missingFx = parseStatementPages(
      [
        [
          row(750, [406, 'Portfolio Statement']),
          row(724, [406, 'As of August 31, 2026']),
          row(612, [72, 'Portfolio Summary']),
          row(544, [47, 'Cash'], [151, 'USD*'], [256, '1002003019'], [524, '100.00']),
        ],
      ],
      '1002003019',
    );
    expect(missingFx).toBeNull();

    // consolidateMonthlyCheckpoints sorts multiple months and skips USD without FX
    expect(
      consolidateMonthlyCheckpoints([
        totalOnly,
        cadOnly,
        {
          format: 'legacy',
          periodEndDate: '2026-02-28',
          currency: 'USD',
          totalValueCad: null,
          totalValueNative: 500,
          fxRateUsdToCad: null,
          activities: [],
        },
      ]),
    ).toEqual([
      { date: '2026-06-30', amount: 750 },
      { date: '2026-07-31', amount: 999.5 },
    ]);
  });
});
