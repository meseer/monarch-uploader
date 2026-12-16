import { describe, it, expect } from 'vitest';
import {
  buildFundingRows,
  buildOrderRows,
  epochMsToLocalDate,
  processOrderRow,
} from '../../../src/integrations/webull/sinks/monarch/transactions';

describe('webull transactions', () => {
  it('formats epoch ms to local YYYY-MM-DD and rejects invalid timestamps', () => {
    const sample = new Date(2026, 4, 15, 14, 30, 0).getTime();
    expect(epochMsToLocalDate(sample)).toBe('2026-05-15');
    expect(epochMsToLocalDate(null)).toBeNull();
    expect(epochMsToLocalDate(0)).toBeNull();
    expect(epochMsToLocalDate(Number.NaN)).toBeNull();
  });

  it('filters to Filled orders, computes signed amounts with fees, deduplicates, and sorts oldest-first', () => {
    const tBuy = new Date(2026, 4, 10, 11, 0, 0).getTime();
    const tSell = new Date(2026, 4, 12, 15, 0, 0).getTime();
    const tOld = new Date(2026, 2, 1, 10, 0, 0).getTime();

    const items = [
      {
        id: 'ord-sell-1',
        status: 'Filled',
        action: 'SELL',
        orderType: 'LMT',
        filledQuantity: '10',
        avgFilledPrice: '25.00',
        filledAmount: '250.00',
        fee: '1.25',
        filledTime0: tSell,
        ticker: { symbol: 'ACME', name: 'Acme Corp', currencyCode: 'USD' },
      },
      {
        id: 'ord-buy-1',
        status: 'Filled',
        action: 'BUY',
        orderType: 'LMT',
        filledQuantity: '20',
        avgFilledPrice: '10.00',
        filledAmount: '200.00',
        fee: '0.50',
        filledTime0: tBuy,
        ticker: { symbol: 'FOO', name: 'Foo Inc', currencyCode: 'CAD' },
      },
      // Duplicate ID should be ignored
      {
        id: 'ord-buy-1',
        status: 'Filled',
        action: 'BUY',
        filledAmount: '200.00',
        filledTime0: tBuy,
        ticker: { symbol: 'FOO', currencyCode: 'CAD' },
      },
      // Cancelled order should be ignored
      {
        id: 'ord-cancel-1',
        status: 'Cancelled',
        action: 'BUY',
        filledAmount: '0',
        createTime0: tSell,
        ticker: { symbol: 'BAR', currencyCode: 'USD' },
      },
      // Older than fromDate
      {
        id: 'ord-old-1',
        status: 'Filled',
        action: 'BUY',
        filledAmount: '100.00',
        filledTime0: tOld,
        ticker: { symbol: 'OLD', currencyCode: 'CAD' },
      },
      // Malformed filled order reported as invalid
      {
        id: '',
        status: 'Filled',
        action: 'OTHER',
        filledAmount: '0',
        ticker: { symbol: 'BAD' },
      },
    ];

    const { rows, invalid } = buildOrderRows(items, '2026-05-01');
    expect(rows).toHaveLength(2);
    expect(invalid).toHaveLength(1);
    expect(invalid[0].reasons.length).toBeGreaterThanOrEqual(3);

    // Sorted oldest-first: BUY then SELL
    expect(rows[0].referenceNumber).toBe('ord-buy-1');
    expect(rows[0].amount).toBe(-200.5);
    expect(rows[0].currency).toBe('CAD');

    expect(rows[1].referenceNumber).toBe('ord-sell-1');
    expect(rows[1].amount).toBe(248.75);
    expect(rows[1].currency).toBe('USD');
  });

  it('processes order rows into Monarch transactions with currency note for USD', () => {
    const cadTx = processOrderRow({
      referenceNumber: 'ord-buy-1',
      date: '2026-05-10',
      action: 'BUY',
      symbol: 'FOO',
      name: 'Foo Inc',
      currency: 'CAD',
      quantity: 20,
      avgPrice: 10,
      filledAmount: 200,
      fee: 0,
      amount: -200,
      orderType: 'LMT',
      status: 'Filled',
    });
    expect(cadTx).toMatchObject({
      date: '2026-05-10',
      merchant: 'FOO',
      amount: -200,
      referenceNumber: 'ord-buy-1',
      autoCategory: 'Buy',
      isPending: false,
      pendingId: null,
      notes: 'BUY 20 FOO (LMT @ 10, Filled)',
    });

    const usdTx = processOrderRow({
      referenceNumber: 'ord-sell-1',
      date: '2026-05-12',
      action: 'SELL',
      symbol: 'ACME',
      name: 'Acme Corp',
      currency: 'USD',
      quantity: 10,
      avgPrice: 25,
      filledAmount: 250,
      fee: 1.25,
      amount: 248.75,
      orderType: 'LMT',
      status: 'Filled',
    });
    expect(usdTx.autoCategory).toBe('Sell');
    expect(usdTx.notes).toBe('SELL 10 ACME (LMT @ 25, Filled), fee 1.25\nAmount in USD');

    // Minimal order without orderType, avgPrice, quantity, or name
    const minTx = processOrderRow({
      referenceNumber: 'ord-min-1',
      date: '2026-05-12',
      action: 'BUY',
      symbol: 'Unknown security',
      name: '',
      currency: 'CAD',
      quantity: 0,
      avgPrice: null,
      filledAmount: 50,
      fee: 0,
      amount: -50,
      orderType: '',
      status: '',
    });
    expect(minTx.notes).toBe('BUY Unknown security');
    expect(minTx.originalStatement).toBe('BUY Unknown security');
  });

  it('handles numeric fields, fallback timestamps, same-day sorting, and null items', () => {
    const t = new Date(2026, 4, 15, 10, 0, 0).getTime();
    const { rows, invalid } = buildOrderRows([
      null,
      {
        id: 'ord-b',
        status: 'Filled',
        action: 'BUY',
        totalQuantity: 5,
        lmtPrice: 12.5,
        filledAmount: 62.5,
        fee: 0,
        createTime0: t,
        ticker: { name: 'Beta Co' },
      },
      {
        id: 'ord-a',
        status: 'Filled',
        action: 'SELL',
        filledQuantity: 2,
        avgFilledPrice: 15,
        filledAmount: 30,
        updateTime0: t,
        ticker: { disSymbol: 'ALPH', tinyName: 'Alpha', currencyCode: 'USD' },
      },
      {
        id: 'ord-bad-ts',
        status: 'Filled',
        action: 'BUY',
        filledAmount: '10',
      },
    ]);
    expect(invalid).toHaveLength(1);
    expect(rows.map((r) => r.referenceNumber)).toEqual(['ord-a', 'ord-b']);
    expect(rows[0].symbol).toBe('ALPH');
    expect(rows[1].symbol).toBe('Beta Co');
    expect(rows[1].currency).toBe('CAD');
  });

  it('normalizes and processes completed funding transfers (deposits and withdrawals)', () => {
    const t1 = new Date(2026, 4, 2, 10, 0, 0).getTime();
    const rows = buildFundingRows([
      null,
      {
        transferId: 'tx-1',
        direction: 'INCOMING',
        status: 'COMPLETED',
        amount: '2500.00',
        currency: 'CAD',
        transferType: 'EFT',
        finishTime0: t1,
      },
      // Duplicate transferId ignored
      {
        transferId: 'tx-1',
        direction: 'INCOMING',
        status: 'COMPLETED',
        amount: '2500.00',
        finishTime0: t1,
      },
      // Non-completed status ignored
      {
        id: 'tx-pending',
        direction: 'INCOMING',
        status: 'PROCESSING',
        amount: '100.00',
        finishTime: '2026-05-03',
      },
      // Outgoing USD wire with ISO date string
      {
        id: 'tx-2',
        direction: 'OUTGOING',
        status: 'SUCCESS',
        amount: 500,
        currency: 'USD',
        type: 'WIRE',
        finishTime: '2026-05-04T12:00:00Z',
      },
      // Older than fromDate
      {
        id: 'tx-old',
        direction: 'INCOMING',
        status: 'COMPLETED',
        amount: '100',
        createTime: '2026-01-01',
      },
      // Missing amount/date ignored
      { id: 'tx-bad', status: 'COMPLETED', amount: 0 },
      // Numeric finishTime & non-ISO date string & same-day tie-breaker
      {
        id: 'tx-3',
        direction: 'INCOMING',
        amount: '100',
        finishTime: t1,
      },
      {
        id: 'tx-4',
        direction: 'INCOMING',
        status: 'COMPLETED',
        amount: '50',
        createTime: 'May 06, 2026',
      },
    ], '2026-05-01');

    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({
      kind: 'transfer',
      referenceNumber: 'wb-transfer-tx-1',
      date: '2026-05-02',
      amount: 2500,
      currency: 'CAD',
    });
    expect(rows[2]).toMatchObject({
      kind: 'transfer',
      referenceNumber: 'wb-transfer-tx-2',
      date: '2026-05-04',
      amount: -500,
      currency: 'USD',
    });

    const processedIn = processOrderRow(rows[0]);
    expect(processedIn).toMatchObject({
      merchant: 'Transfer In',
      autoCategory: 'Transfer',
      amount: 2500,
      notes: 'Deposit (EFT)',
    });

    expect(processOrderRow(rows[1]).notes).toBe('Deposit');

    const processedOut = processOrderRow(rows[2]);
    expect(processedOut).toMatchObject({
      merchant: 'Transfer Out',
      autoCategory: 'Transfer',
      amount: -500,
      notes: 'Withdrawal (WIRE)\nAmount in USD',
    });
  });
});
