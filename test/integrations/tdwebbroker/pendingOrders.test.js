import {
  pendingIdFields,
  processPendingOrder,
} from '../../../src/integrations/tdwebbroker/sinks/monarch/pendingOrders';
import { CAD_NO, activity } from './helpers';
import { buildActivityRows } from '../../../src/integrations/tdwebbroker/source/activityRows';
import { normalizeOpenOrders } from '../../../src/integrations/tdwebbroker/source/openOrders';
import { enrichActivityFromOrders } from '../../../src/integrations/tdwebbroker/source/enrichRows';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn() }));

const order = (overrides = {}) => ({
  id: 'ord-1',
  accountNumber: CAD_NO,
  orderSubmissionDate: '2026-01-15T09:45:00-0500',
  quantity: 10,
  security: { symbol: 'aaa' },
  extendedTerms: { orderAction: 'BUY', orderType: 'LIMIT', limitPrice: 10 },
  orderEstimate: { principalValue: 100, commission: 9.99, total: 109.99 },
  orderStatus: 'OPEN',
  ...overrides,
});

describe('normalizeOpenOrders', () => {
  it('turns an open buy into a negative pending amount', () => {
    const [pending] = normalizeOpenOrders([order({ orderNumber: 'ab-123456' })], 'CAD');
    expect(pending).toEqual({
      source: 'order',
      orderId: 'ord-1',
      orderNumber: 'AB-123456',
      accountId: CAD_NO,
      currency: 'CAD',
      date: '2026-01-15',
      side: 'BUY',
      symbol: 'AAA',
      description: '',
      quantity: 10,
      amount: -109.99,
      orderType: 'LIMIT',
      limitPrice: 10,
      status: 'OPEN',
    });
  });

  it('estimates amounts when the total is missing', () => {
    const noTotal = order({ orderEstimate: { principalValue: 100, commission: 5 } });
    const limitOnly = order({ orderEstimate: {} });
    const sell = order({
      extendedTerms: { orderAction: 'SELL', limitPrice: 20 },
      orderEstimate: { principalValue: 200, commission: 10 },
    });
    const sellFromLimit = order({ extendedTerms: { orderAction: 'SELL', limitPrice: 20 }, orderEstimate: undefined });
    expect(normalizeOpenOrders([noTotal, limitOnly, sell, sellFromLimit], 'CAD').map((p) => p.amount)).toEqual([
      -105, -100, 190, 200,
    ]);
  });

  it('drops cancelled/expired orders while keeping partially filled and same-day filled orders, and sorts by date', () => {
    const kept = normalizeOpenOrders(
      [
        order({
          id: 'late',
          orderSubmissionDate: '2026-01-20T10:00:00-0500',
          security: { displayTicker: 'bbb' },
          orderStatus: 'PARTIALLY_FILLED',
        }),
        order({ orderStatus: 'CANCELLED' }),
        order({ orderStatus: 'EXPIRED' }),
        order({ id: 'filled-today', orderSubmissionDate: '2026-01-18T10:00:00-0500', orderStatus: 'FILLED' }),
        order({ extendedTerms: { orderAction: 'SHORT' } }),
        order({ security: {} }),
        order({ quantity: 0 }),
        order({ orderSubmissionDate: undefined }),
        order({ id: undefined }),
        order({ orderEstimate: {}, extendedTerms: { orderAction: 'BUY', orderType: 'MARKET' } }),
        order({ id: 'early' }),
      ],
      'USD',
    );
    expect(kept.map((p) => p.orderId)).toEqual(['early', 'filled-today', 'late']);
    expect(kept[1]).toMatchObject({ status: 'FILLED', orderNumber: null });
    expect(kept[2]).toMatchObject({ symbol: 'BBB', currency: 'USD', status: 'PARTIALLY_FILLED' });
  });

  it('keeps defaults for orders without type, limit or status', () => {
    const [pending] = normalizeOpenOrders(
      [order({ extendedTerms: { orderAction: 'BUY' }, orderStatus: undefined })],
      'CAD',
    );
    expect(pending).toMatchObject({ orderType: '', limitPrice: null, status: '', amount: -109.99 });
  });
});

describe('pending id fields', () => {
  it('match by confirmation/order number across different dates when available', async () => {
    const [pending] = normalizeOpenOrders(
      [order({ orderNumber: 'AB-123456', orderSubmissionDate: '2026-01-10T09:45:00-0500' })],
      'CAD',
    );
    const { rows } = await buildActivityRows(CAD_NO, 'CAD', [
      [
        activity({
          tradeDate: '2026-01-15T00:00:00-0500',
          action: 'BUY',
          description: 'SAMPLE ETF AB-123456',
          securityNumber: '12345A',
          quantity: 10,
          netAmount: -109.5,
        }),
      ],
    ]);
    expect(pendingIdFields(pending)).toEqual([CAD_NO, 'order', 'AB-123456']);
    expect(pendingIdFields(rows[0])).toEqual(pendingIdFields(pending));
  });

  it('fall back to date/side/symbol/quantity when order number is absent', async () => {
    const [pending] = normalizeOpenOrders([order()], 'CAD');
    const { rows } = await buildActivityRows(CAD_NO, 'CAD', [
      [activity({ action: 'BUY', symbol: 'AAA', quantity: 10, netAmount: -109.5 })],
    ]);
    expect(pendingIdFields(rows[0])).toEqual(pendingIdFields(pending));
    expect(pendingIdFields(pending)).toEqual([CAD_NO, '2026-01-15', 'BUY', 'AAA', '10']);
  });

  it('never match an order for non-trade rows', async () => {
    const { rows } = await buildActivityRows(CAD_NO, 'CAD', [[activity()]]);
    expect(pendingIdFields(rows[0])).toEqual([CAD_NO, 'activity', rows[0].referenceNumber]);
  });

  it('use the absolute quantity of a sell', async () => {
    const { rows } = await buildActivityRows(CAD_NO, 'CAD', [
      [activity({ action: 'SELL', symbol: 'A', quantity: -3, netAmount: 30 })],
    ]);
    expect(pendingIdFields(rows[0]).slice(2)).toEqual(['SELL', 'A', '3']);
    const { rows: noQty } = await buildActivityRows(CAD_NO, 'CAD', [
      [activity({ action: 'SELL', symbol: 'A', quantity: undefined, netAmount: 30 })],
    ]);
    expect(pendingIdFields(noQty[0]).at(-1)).toBe('0');
  });
});

describe('enrichActivityFromOrders', () => {
  it('attaches symbol and order details to matching buy/sell activity rows so pending ids align', async () => {
    const expiredOrder = order({
      quantity: 21302,
      security: { symbol: 'WRONG' },
      extendedTerms: { orderAction: 'BUY', orderType: 'LIMIT', limitPrice: 14.5, averageFillPrice: 0 },
      orderStatus: 'EXPIRED',
    });
    const filledOrder = order({
      quantity: 21302,
      security: { symbol: 'DLR', description: 'GLB X US DOLL CURR-A ETF' },
      extendedTerms: { orderAction: 'BUY', orderType: 'LIMIT', limitPrice: 14.64, averageFillPrice: 14.63 },
      orderStatus: 'FILLED',
    });
    const gtcSell = order({
      orderSubmissionDate: '2026-01-10T09:30:00-0500',
      details: { lastUpdatedTimestamp: '2026-01-15T14:00:00-0500' },
      quantity: 5,
      security: { displayTicker: 'XEQT' },
      extendedTerms: { orderAction: 'SELL', orderType: '', limitPrice: 0, averageFillPrice: 0 },
      orderStatus: '',
    });
    const { rows } = await buildActivityRows(CAD_NO, 'CAD', [
      [
        activity({
          action: 'BUY',
          securityNumber: '28749F',
          quantity: 21302,
          netAmount: -311658.25,
          commission: -9.99,
        }),
        activity({ action: 'SELL', securityNumber: '11111A', quantity: -5, netAmount: 150 }),
        activity({ action: 'BUY', securityNumber: '22222B', quantity: 99, netAmount: -99 }),
        activity({ action: 'TFR-IN', netAmount: 100 }),
      ],
    ]);
    const enriched = enrichActivityFromOrders(rows, [expiredOrder, order({ security: {} }), filledOrder, gtcSell]);
    const buy = enriched.find((r) => r.securityNumber === '28749F');
    const sell = enriched.find((r) => r.securityNumber === '11111A');
    const unmatched = enriched.find((r) => r.securityNumber === '22222B');
    expect(buy.symbol).toBe('DLR');
    expect(buy.orderInfo).toEqual({ orderType: 'LIMIT', limitPrice: 14.64, averageFillPrice: 14.63, status: 'FILLED' });
    expect(sell.symbol).toBe('XEQT');
    expect(sell.orderInfo).toEqual({
      orderType: undefined,
      limitPrice: null,
      averageFillPrice: null,
      status: undefined,
    });
    expect(unmatched.orderInfo).toBeUndefined();

    const [pending] = normalizeOpenOrders([{ ...filledOrder, orderStatus: 'PARTIALLY_FILLED' }], 'CAD');
    expect(pendingIdFields(buy)).toEqual(pendingIdFields(pending));
    expect(enrichActivityFromOrders(enriched, [])).toEqual(enriched);
    // Already-enriched rows are not overwritten by a second pass
    expect(
      enrichActivityFromOrders(enriched, [{ ...filledOrder, orderStatus: 'OTHER' }]).find(
        (r) => r.securityNumber === '28749F',
      ).orderInfo.status,
    ).toBe('FILLED');
  });

  it('matches by orderNumber first even when submission date and quantity differ', async () => {
    const gtcOrder = order({
      orderNumber: 'XY-555555',
      orderSubmissionDate: '2026-01-02T09:30:00-0500',
      quantity: 100,
      security: { symbol: 'BBB' },
      extendedTerms: { orderAction: 'BUY', orderType: 'LIMIT', limitPrice: 20, averageFillPrice: 19.9 },
      orderStatus: 'FILLED',
    });
    const { rows } = await buildActivityRows(CAD_NO, 'CAD', [
      [
        activity({
          tradeDate: '2026-01-15T00:00:00-0500',
          action: 'BUY',
          description: 'BETA ETF XY-555555',
          securityNumber: '55555B',
          quantity: 100,
          netAmount: -2000,
        }),
      ],
    ]);
    const [enriched] = enrichActivityFromOrders(rows, [gtcOrder]);
    expect(enriched.symbol).toBe('BBB');
    expect(enriched.orderNumber).toBe('XY-555555');
    expect(enriched.orderInfo).toEqual({
      orderType: 'LIMIT',
      limitPrice: 20,
      averageFillPrice: 19.9,
      status: 'FILLED',
    });
  });
});

describe('processPendingOrder', () => {
  it('builds a pending row with order summary in notes and description in originalStatement', () => {
    const [pending] = normalizeOpenOrders(
      [order({ orderNumber: 'AB-123456', security: { symbol: 'aaa', description: 'Alpha ETF' } })],
      'CAD',
    );
    expect(processPendingOrder({ ...pending, generatedId: 'tdwebbroker-tx:abc' })).toEqual({
      date: '2026-01-15',
      merchant: 'AAA',
      originalStatement: 'Alpha ETF',
      amount: -109.99,
      referenceNumber: 'tdwebbroker-tx:abc',
      isPending: true,
      pendingId: 'tdwebbroker-tx:abc',
      autoCategory: 'Buy',
      notes: 'BUY 10 AAA (LIMIT @ 10, OPEN), order AB-123456',
      tags: [],
    });
  });

  it('describes a market sell without an id yet and tags non-CAD pending orders with currency', () => {
    const [pending] = normalizeOpenOrders(
      [
        order({
          extendedTerms: { orderAction: 'SELL' },
          orderEstimate: { principalValue: 50 },
          orderStatus: '',
        }),
      ],
      'USD',
    );
    expect(processPendingOrder(pending)).toMatchObject({
      originalStatement: 'AAA',
      notes: 'SELL 10 AAA (order, open)',
      referenceNumber: '',
      pendingId: null,
      autoCategory: 'Sell',
      amount: 50,
      tags: ['USD'],
    });
  });
});
