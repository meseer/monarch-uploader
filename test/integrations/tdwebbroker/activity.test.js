import { processActivityRow } from '../../../src/integrations/tdwebbroker/sinks/monarch/activity';
import { CAD_NO, USD_NO, activity } from './helpers';
import {
  buildActivityRows,
  classifyAction,
  extractOrderNumber,
  isSecurityTransfer,
  securityOf,
} from '../../../src/integrations/tdwebbroker/source/activityRows';
import { enrichSecuritySymbols, matchSiblingTransfers } from '../../../src/integrations/tdwebbroker/source/enrichRows';

describe('classifyAction', () => {
  it('maps known action codes and rejects unknown ones', () => {
    expect(classifyAction('BUY')).toEqual({ kind: 'buy', category: 'Buy' });
    expect(classifyAction('sell')).toEqual({ kind: 'sell', category: 'Sell' });
    expect(classifyAction('DIV')).toEqual({ kind: 'dividend', category: 'Dividends & Capital Gains' });
    expect(classifyAction('INT')).toEqual({ kind: 'interest', category: 'Interest' });
    expect(classifyAction('HST')).toEqual({ kind: 'fee', category: 'Financial Fees' });
    expect(classifyAction(' TFR-IN ')).toEqual({ kind: 'transfer', category: 'Transfer' });
    expect(classifyAction('WDR')).toEqual({ kind: 'transfer', category: 'Transfer' });
    expect(classifyAction('BUYBACK')).toBeNull();
    expect(classifyAction('XYZ')).toBeNull();
    expect(classifyAction(undefined)).toBeNull();
  });

  it('extracts trailing TD confirmation/order numbers from descriptions', () => {
    expect(extractOrderNumber('SAMPLE ETF AB-123456')).toBe('AB-123456');
    expect(extractOrderNumber('SAMPLE ETF\nxy-987654 ')).toBe('XY-987654');
    expect(extractOrderNumber('RE: SEC.146(16) ITA')).toBeNull();
    expect(extractOrderNumber(undefined)).toBeNull();
  });

  it('identifies the security by symbol, else security number', () => {
    expect(securityOf({ symbol: 'abc', securityNumber: '123' })).toBe('ABC');
    expect(securityOf({ securityNumber: '123' })).toBe('123');
    expect(securityOf({})).toBe('');
  });
});

describe('buildActivityRows', () => {
  it('generates stable ids, sorts oldest-first and keeps the written date', async () => {
    const records = [activity({ tradeDate: '2026-02-01T00:00:00-0500' }), activity()];
    const first = await buildActivityRows(CAD_NO, 'CAD', [records]);
    const again = await buildActivityRows(CAD_NO, 'CAD', [[...records].reverse()]);

    expect(first.rows.map((r) => r.date)).toEqual(['2026-01-15', '2026-02-01']);
    expect(first.rows[0]).toMatchObject({
      accountId: CAD_NO,
      currency: 'CAD',
      actionCode: 'TFR-IN',
      kind: 'transfer',
      amount: 100,
    });
    expect(first.rows[0].referenceNumber).toMatch(/^tdwebbroker:[0-9a-f]{16}$/);
    expect(again.rows.map((r) => r.referenceNumber)).toEqual(first.rows.map((r) => r.referenceNumber));
    expect(first.invalid).toEqual([]);
  });

  it('falls back to the effective date when the trade date is missing', async () => {
    const { rows } = await buildActivityRows(CAD_NO, 'CAD', [[activity({ tradeDate: undefined })]]);
    expect(rows[0].date).toBe('2026-01-15');
  });

  it('does not depend on the description', async () => {
    const a = await buildActivityRows(CAD_NO, 'CAD', [[activity({ description: 'ONE' })]]);
    const b = await buildActivityRows(CAD_NO, 'CAD', [[activity({ description: 'TWO' })]]);
    expect(a.rows[0].referenceNumber).toBe(b.rows[0].referenceNumber);
  });

  it('gives identical rows their own ids and merges overlapping lists', async () => {
    const twin = activity({ action: 'BUY', symbol: 'AAA', quantity: 10, netAmount: -100 });
    const history = [twin, twin];
    const recent = [twin, activity({ tradeDate: '2026-01-20T00:00:00-0500' })];
    const { rows } = await buildActivityRows(CAD_NO, 'CAD', [history, recent]);

    const buys = rows.filter((r) => r.kind === 'buy');
    expect(buys).toHaveLength(2);
    expect(new Set(buys.map((r) => r.referenceNumber)).size).toBe(2);
    expect(rows).toHaveLength(3);
  });

  it('separates accounts in the id', async () => {
    const cad = await buildActivityRows(CAD_NO, 'CAD', [[activity()]]);
    const usd = await buildActivityRows(USD_NO, 'USD', [[activity()]]);
    expect(cad.rows[0].referenceNumber).not.toBe(usd.rows[0].referenceNumber);
  });

  it('skips and reports rows it cannot use, once even when both lists have them', async () => {
    const bad = [
      activity({ action: 'MYSTERY', netAmount: 5 }),
      activity({ tradeDate: 'n/a', effectiveDate: undefined, description: undefined }),
      activity({ netAmount: undefined, action: '' }),
    ];
    const { rows, invalid } = await buildActivityRows(CAD_NO, 'CAD', [bad, [bad[0]]]);
    expect(rows).toEqual([]);
    expect(invalid).toHaveLength(3);
    expect(invalid[0]).toEqual({
      date: '2026-01-15',
      description: 'SAMPLE ROW',
      amount: 5,
      reasons: ['Action "MYSTERY" is not supported yet.'],
    });
    expect(invalid[1]).toMatchObject({ date: undefined, description: 'TFR-IN', reasons: ['It has no trade date.'] });
    expect(invalid[2].reasons).toEqual(['It has no net amount.', 'It has no action code.']);
    expect(invalid[2].amount).toBeUndefined();
  });

  it('reports a row without description or action generically', async () => {
    const { invalid } = await buildActivityRows(CAD_NO, 'CAD', [[{ netAmount: 1 }]]);
    expect(invalid[0].description).toBe('Unknown activity');
  });

  it('prefers authoritative EOD rows over REAL_TIME rows on covered dates', async () => {
    const eod = [
      activity({
        tradeDate: '2026-01-15T00:00:00-0500',
        action: 'BUY',
        description: 'SAMPLE ETF AB-123456',
        securityNumber: '12345A',
        quantity: 102,
        commission: -9.99,
        netAmount: -1500,
        price: 14.6,
      }),
    ];
    const recent = [
      activity({
        tradeDate: '2026-01-16T00:00:00-0500',
        action: 'TFR-IN',
        netAmount: 50,
      }),
      activity({
        tradeDate: '2026-01-15T00:00:00-0500',
        action: 'BUY',
        description: 'SAMPLE ETF',
        securityNumber: '12345A',
        quantity: 100,
        netAmount: 0,
        price: 14.6,
      }),
      activity({
        tradeDate: '2026-01-15T00:00:00-0500',
        action: 'BUY',
        description: 'SAMPLE ETF\nAB-123456',
        securityNumber: '12345A',
        quantity: 2,
        commission: -9.99,
        netAmount: -1500,
        price: 14.65,
      }),
      activity({ tradeDate: 'invalid', effectiveDate: undefined, action: 'BUY', netAmount: -1 }),
    ];
    const { rows, invalid } = await buildActivityRows(CAD_NO, 'CAD', [eod, recent], { authoritativeFirst: true });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ date: '2026-01-15', quantity: 102, amount: -1500, orderNumber: 'AB-123456' });
    expect(rows[1]).toMatchObject({ date: '2026-01-16', amount: 50 });
    expect(invalid).toHaveLength(1);
  });

  it('collapses REAL_TIME $0 partial-fill legs into the sibling non-zero trade leg', async () => {
    const splitLegs = [
      activity({
        tradeDate: '2026-01-15T00:00:00-0500',
        action: 'BUY',
        description: 'SAMPLE ETF',
        securityNumber: '12345A',
        quantity: 100,
        netAmount: 0,
        price: 14.6,
      }),
      activity({
        tradeDate: '2026-01-15T00:00:00-0500',
        action: 'BUY',
        description: 'SAMPLE ETF\nAB-123456',
        securityNumber: '12345A',
        quantity: 2,
        commission: -9.99,
        netAmount: -1500,
        price: 14.65,
      }),
      // Standalone $0 row with no non-zero sibling is kept as-is
      activity({
        tradeDate: '2026-01-16T00:00:00-0500',
        action: 'SELL',
        description: 'OTHER ETF',
        securityNumber: '99999Z',
        quantity: -5,
        netAmount: 0,
      }),
    ];
    const eod = [
      activity({
        tradeDate: '2026-01-15T00:00:00-0500',
        action: 'BUY',
        description: 'SAMPLE ETF AB-123456',
        securityNumber: '12345A',
        quantity: 102,
        commission: -9.99,
        netAmount: -1500,
        price: 14.6,
      }),
    ];
    const fromRealTime = await buildActivityRows(CAD_NO, 'CAD', [splitLegs]);
    const fromEod = await buildActivityRows(CAD_NO, 'CAD', [eod]);
    expect(fromRealTime.rows).toHaveLength(2);
    expect(fromRealTime.rows[0]).toMatchObject({ quantity: 102, amount: -1500, orderNumber: 'AB-123456' });
    expect(fromRealTime.rows[0].referenceNumber).toBe(fromEod.rows[0].referenceNumber);
    expect(fromRealTime.rows[1]).toMatchObject({ date: '2026-01-16', amount: 0, quantity: -5 });
  });

  it('collapses paired offsetting security-transfer legs regardless of order', async () => {
    const cadOut = [
      activity({ action: 'TFROUT', description: 'SAMPLE ETF', securityNumber: '', quantity: 0, netAmount: -1500 }),
      activity({
        action: 'TFROUT',
        description: 'SAMPLE ETF',
        securityNumber: '12345A',
        quantity: -100,
        netAmount: 1500,
      }),
    ];
    const usdInReversed = [
      activity({
        action: 'TFR-IN',
        description: 'SAMPLE ETF',
        securityNumber: '12345A',
        quantity: 100,
        netAmount: -1100,
      }),
      activity({ action: 'TFR-IN', description: 'SAMPLE ETF', securityNumber: '', quantity: 0, netAmount: 1100 }),
    ];
    const unmatched = [
      activity({ action: 'TFROUT', description: 'CASH', securityNumber: '', quantity: 0, netAmount: -200 }),
      activity({ action: 'TFROUT', description: 'ZERO', securityNumber: '', quantity: 0, netAmount: 0 }),
      activity({ action: 'TFROUT', description: 'ODD', securityNumber: '12345A', quantity: 0, netAmount: -50 }),
      activity({
        tradeDate: '2026-01-16T00:00:00-0500',
        action: 'TFROUT',
        description: 'CASH',
        securityNumber: '12345A',
        quantity: -10,
        netAmount: 200,
      }),
      activity({ action: 'TFR-IN', description: 'CASH', securityNumber: '12345A', quantity: 10, netAmount: 200 }),
      activity({ action: 'TFROUT', description: 'OTHER', securityNumber: '12345A', quantity: -10, netAmount: 200 }),
      activity({ action: 'TFROUT', description: 'CASH', securityNumber: '12345A', quantity: -10, netAmount: 199 }),
    ];

    const cad = await buildActivityRows(CAD_NO, 'CAD', [cadOut]);
    expect(cad.rows).toHaveLength(1);
    expect(cad.rows[0]).toMatchObject({
      actionCode: 'TFROUT',
      securityNumber: '12345A',
      quantity: -100,
      amount: -1500,
    });

    const usd = await buildActivityRows(USD_NO, 'USD', [usdInReversed]);
    expect(usd.rows).toHaveLength(1);
    expect(usd.rows[0]).toMatchObject({
      actionCode: 'TFR-IN',
      securityNumber: '12345A',
      quantity: 100,
      amount: 1100,
    });

    const kept = await buildActivityRows(CAD_NO, 'CAD', [unmatched]);
    expect(kept.rows).toHaveLength(7);
  });
});

describe('security transfer enrichment', () => {
  it('fills missing ticker symbols from a security-number map', async () => {
    const { rows } = await buildActivityRows(CAD_NO, 'CAD', [
      [
        activity({
          action: 'TFROUT',
          description: 'SAMPLE ETF',
          securityNumber: '12345A',
          quantity: -100,
          netAmount: -1500,
        }),
        activity({ action: 'TFR-IN', description: 'CASH', securityNumber: '', quantity: 0, netAmount: 500 }),
        activity({ action: 'TFROUT', description: 'UNKNOWN', securityNumber: '99999Z', quantity: -10, netAmount: -50 }),
      ],
    ]);
    expect(enrichSecuritySymbols(rows, new Map())).toBe(rows);
    const enriched = enrichSecuritySymbols(rows, new Map([['12345A', 'AAA']]));
    expect(enriched[0].symbol).toBe('AAA');
    expect(enriched[1].symbol).toBeUndefined();
    expect(enriched[2].symbol).toBeUndefined();
  });

  it('matches opposite-side security transfers across sibling accounts', async () => {
    const cad = (
      await buildActivityRows(CAD_NO, 'CAD', [
        [
          activity({
            action: 'TFROUT',
            description: 'SAMPLE ETF',
            securityNumber: '12345A',
            quantity: -100,
            netAmount: -1500,
          }),
          activity({ action: 'TFROUT', description: 'BY SYMBOL', symbol: 'BBB', quantity: -50, netAmount: -500 }),
          activity({
            action: 'TFR-IN',
            description: 'SAME DIR',
            securityNumber: '12345A',
            quantity: 100,
            netAmount: 1500,
          }),
          activity({
            tradeDate: '2026-01-16T00:00:00-0500',
            action: 'TFROUT',
            description: 'DIFF DATE',
            securityNumber: '12345A',
            quantity: -100,
            netAmount: -1500,
          }),
          activity({
            action: 'TFROUT',
            description: 'DIFF QTY',
            securityNumber: '12345A',
            quantity: -25,
            netAmount: -250,
          }),
          activity({
            action: 'TFROUT',
            description: 'ZERO QTY',
            securityNumber: '12345A',
            quantity: 0,
            netAmount: -10,
          }),
          activity({ action: 'TFR-IN', description: 'CASH', securityNumber: '', quantity: 0, netAmount: 500 }),
        ],
      ])
    ).rows;
    const usd = (
      await buildActivityRows(USD_NO, 'USD', [
        [
          activity({
            action: 'TFR-IN',
            description: 'SAMPLE ETF',
            securityNumber: '12345A',
            quantity: 100,
            netAmount: 1100,
          }),
          activity({ action: 'TFR-IN', description: 'BY SYMBOL', symbol: 'BBB', quantity: 50, netAmount: 360 }),
        ],
      ])
    ).rows;

    expect(matchSiblingTransfers(cad, [], 'USD')).toBe(cad);
    const matchedCad = matchSiblingTransfers(cad, usd, 'USD');
    expect(matchedCad.find((r) => r.description === 'SAMPLE ETF').counterpartyCurrency).toBe('USD');
    expect(matchedCad.find((r) => r.description === 'BY SYMBOL').counterpartyCurrency).toBe('USD');
    expect(matchedCad.find((r) => r.description === 'SAME DIR').counterpartyCurrency).toBeUndefined();
    expect(matchedCad.find((r) => r.description === 'DIFF DATE').counterpartyCurrency).toBeUndefined();
    expect(matchedCad.find((r) => r.description === 'DIFF QTY').counterpartyCurrency).toBeUndefined();
    expect(matchedCad.find((r) => r.description === 'ZERO QTY').counterpartyCurrency).toBeUndefined();
    expect(matchedCad.find((r) => r.description === 'CASH').counterpartyCurrency).toBeUndefined();
    // Already-matched rows are not overwritten
    expect(
      matchSiblingTransfers(matchedCad, usd, 'EUR').find((r) => r.description === 'SAMPLE ETF').counterpartyCurrency,
    ).toBe('USD');

    const matchedUsd = matchSiblingTransfers(usd, cad, 'CAD');
    expect(matchedUsd[0].counterpartyCurrency).toBe('CAD');
    expect(isSecurityTransfer(matchedCad.find((r) => r.description === 'SAMPLE ETF'))).toBe(true);
    expect(isSecurityTransfer(matchedCad.find((r) => r.description === 'CASH'))).toBe(false);
  });
});

describe('processActivityRow', () => {
  const build = async (overrides, currency = 'CAD') =>
    (await buildActivityRows(CAD_NO, currency, [[activity(overrides)]])).rows[0];

  it('uploads a trade with its details in notes and normalizes negative commission', async () => {
    const row = await build({
      action: 'BUY',
      symbol: 'AAA',
      quantity: 10,
      price: 12.5,
      commission: -9.99,
      netAmount: -134.99,
    });
    expect(processActivityRow(row)).toMatchObject({
      date: '2026-01-15',
      merchant: 'AAA',
      originalStatement: 'SAMPLE ROW',
      amount: -134.99,
      isPending: false,
      pendingId: null,
      autoCategory: 'Buy',
      notes: 'BUY 10 AAA @ 12.5, commission 9.99',
      details: 'BUY, settles 2026-01-16',
      tags: [],
    });

    const enriched = {
      ...row,
      symbol: 'DLR',
      price: undefined,
      orderInfo: { orderType: 'LIMIT', limitPrice: 14.63, averageFillPrice: null, status: 'FILLED' },
    };
    expect(processActivityRow(enriched)).toMatchObject({
      merchant: 'DLR',
      notes: 'BUY 10 DLR (LIMIT @ 14.63, FILLED), commission 9.99',
    });

    const enrichedPriceOnly = {
      ...row,
      price: 14.63,
      orderInfo: { orderType: undefined, limitPrice: null, averageFillPrice: null, status: undefined },
    };
    expect(processActivityRow(enrichedPriceOnly).notes).toBe('BUY 10 AAA (order @ 14.63), commission 9.99');

    const enrichedAvgFill = {
      ...row,
      price: undefined,
      orderInfo: { orderType: 'LIMIT', limitPrice: 14.64, averageFillPrice: 14.63, status: 'FILLED' },
    };
    expect(processActivityRow(enrichedAvgFill).notes).toBe('BUY 10 AAA (LIMIT @ 14.63, FILLED), commission 9.99');

    const enrichedEmpty = {
      ...row,
      price: undefined,
      orderInfo: { orderType: undefined, limitPrice: null, averageFillPrice: null, status: undefined },
    };
    expect(processActivityRow(enrichedEmpty).notes).toBe('BUY 10 AAA, commission 9.99');
  });

  it('prefers description over opaque securityNumber when symbol is absent, and names cash rows plainly', async () => {
    const sell = processActivityRow(
      await build(
        {
          action: 'SELL',
          securityNumber: '999',
          description: 'GLB X US DOLL CURR-A ETF',
          quantity: -5,
          netAmount: 50,
          settlementDate: undefined,
        },
        'USD',
      ),
    );
    expect(sell).toMatchObject({
      merchant: 'GLB X US DOLL CURR-A ETF',
      notes: 'SELL 5 GLB X US DOLL CURR-A ETF\nAmount in USD',
      details: 'SELL',
      tags: ['USD'],
    });

    const noDesc = processActivityRow(
      await build({ action: 'SELL', securityNumber: '999', description: '', quantity: -5, netAmount: 50 }),
    );
    expect(noDesc).toMatchObject({ merchant: '999', notes: 'SELL 5 999' });

    expect(processActivityRow(await build({ netAmount: 100 })).merchant).toBe('Transfer In');
    expect(processActivityRow(await build({ action: 'TFR-OUT', netAmount: -100 })).merchant).toBe('Transfer Out');
    expect(processActivityRow(await build({ action: 'INT', netAmount: 1 })).merchant).toBe('Interest');
    expect(processActivityRow(await build({ action: 'FEE', netAmount: -1 })).merchant).toBe('SAMPLE ROW');
    expect(processActivityRow(await build({ action: 'FEE', netAmount: -1, description: '' })).merchant).toBe(
      'TD Direct Investing',
    );
    expect(processActivityRow(await build({ action: 'DIV', netAmount: 3, description: '' })).merchant).toBe(
      'Unknown security',
    );
    expect(processActivityRow(await build({ action: 'DIV', netAmount: 3, description: '' })).originalStatement).toBe(
      'DIV',
    );
    const trade = processActivityRow(
      await build({ action: 'BUY', netAmount: -1, quantity: undefined, symbol: 'B', commission: 0 }),
    );
    expect(trade.notes).toBe('BUY 0 B');

    const tradeWithOrder = processActivityRow(
      await build({
        action: 'BUY',
        symbol: 'AAA',
        description: 'SAMPLE ETF AB-123456',
        quantity: 10,
        price: 12.5,
        commission: -9.99,
        netAmount: -134.99,
      }),
    );
    expect(tradeWithOrder.notes).toBe('BUY 10 AAA @ 12.5, commission 9.99, order AB-123456');
  });

  it('formats security transfer merchants with direction, symbol, and optional currency journal arrows', async () => {
    const cadOut = await build(
      {
        action: 'TFROUT',
        description: 'SAMPLE ETF',
        symbol: 'AAA',
        securityNumber: '12345A',
        quantity: -100,
        netAmount: -1500,
      },
      'CAD',
    );
    expect(processActivityRow(cadOut)).toMatchObject({
      merchant: 'Transfer Out: AAA',
      notes: 'TRANSFER OUT 100 AAA',
    });
    expect(processActivityRow({ ...cadOut, counterpartyCurrency: 'USD' })).toMatchObject({
      merchant: 'Transfer Out: AAA (CAD → USD)',
      notes: 'TRANSFER OUT 100 AAA',
    });

    const usdIn = await build(
      {
        action: 'TFR-IN',
        description: 'SAMPLE ETF',
        symbol: 'AAA',
        securityNumber: '12345A',
        quantity: 100,
        netAmount: 1100,
      },
      'USD',
    );
    expect(processActivityRow(usdIn)).toMatchObject({
      merchant: 'Transfer In: AAA',
      notes: 'TRANSFER IN 100 AAA\nAmount in USD',
    });
    expect(processActivityRow({ ...usdIn, counterpartyCurrency: 'CAD' })).toMatchObject({
      merchant: 'Transfer In: AAA (USD ← CAD)',
      notes: 'TRANSFER IN 100 AAA\nAmount in USD',
    });
  });
});
