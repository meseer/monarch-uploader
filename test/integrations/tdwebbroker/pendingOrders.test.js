import {
  normalizeOpenOrders, pendingIdFields, processPendingOrder,
} from '../../../src/integrations/tdwebbroker/sinks/monarch/pendingOrders';
import { buildActivityRows } from '../../../src/integrations/tdwebbroker/sinks/monarch/activity';
import { CAD_NO, activity } from './helpers';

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
    const [pending] = normalizeOpenOrders([order()], 'CAD');
    expect(pending).toEqual({
      source: 'order', orderId: 'ord-1', accountId: CAD_NO, currency: 'CAD', date: '2026-01-15', side: 'BUY',
      symbol: 'AAA', quantity: 10, amount: -109.99, orderType: 'LIMIT', limitPrice: 10, status: 'OPEN',
    });
  });

  it('estimates amounts when the total is missing', () => {
    const noTotal = order({ orderEstimate: { principalValue: 100, commission: 5 } });
    const limitOnly = order({ orderEstimate: {} });
    const sell = order({ extendedTerms: { orderAction: 'SELL', limitPrice: 20 }, orderEstimate: { principalValue: 200, commission: 10 } });
    const sellFromLimit = order({ extendedTerms: { orderAction: 'SELL', limitPrice: 20 }, orderEstimate: undefined });
    expect(normalizeOpenOrders([noTotal, limitOnly, sell, sellFromLimit], 'CAD').map((p) => p.amount)).toEqual([-105, -100, 190, 200]);
  });

  it('drops orders that cannot fill or cannot be valued, and sorts by date', () => {
    const kept = normalizeOpenOrders([
      order({ id: 'late', orderSubmissionDate: '2026-01-20T10:00:00-0500', security: { displayTicker: 'bbb' } }),
      order({ orderStatus: 'CANCELLED' }),
      order({ orderStatus: 'EXPIRED' }),
      order({ extendedTerms: { orderAction: 'SHORT' } }),
      order({ security: {} }),
      order({ quantity: 0 }),
      order({ orderSubmissionDate: undefined }),
      order({ id: undefined }),
      order({ orderEstimate: {}, extendedTerms: { orderAction: 'BUY', orderType: 'MARKET' } }),
      order({ id: 'early' }),
    ], 'USD');
    expect(kept.map((p) => p.orderId)).toEqual(['early', 'late']);
    expect(kept[1]).toMatchObject({ symbol: 'BBB', currency: 'USD' });
  });

  it('keeps defaults for orders without type, limit or status', () => {
    const [pending] = normalizeOpenOrders([order({ extendedTerms: { orderAction: 'BUY' }, orderStatus: undefined })], 'CAD');
    expect(pending).toMatchObject({ orderType: '', limitPrice: null, status: '', amount: -109.99 });
  });
});

describe('pending id fields', () => {
  it('match between an order and the activity row of its fill', async () => {
    const [pending] = normalizeOpenOrders([order()], 'CAD');
    const { rows } = await buildActivityRows(CAD_NO, 'CAD', [[
      activity({ action: 'BUY', symbol: 'AAA', quantity: 10, netAmount: -109.5 }),
    ]]);
    expect(pendingIdFields(rows[0])).toEqual(pendingIdFields(pending));
    expect(pendingIdFields(pending)).toEqual([CAD_NO, '2026-01-15', 'BUY', 'AAA', '10']);
  });

  it('never match an order for non-trade rows', async () => {
    const { rows } = await buildActivityRows(CAD_NO, 'CAD', [[activity()]]);
    expect(pendingIdFields(rows[0])).toEqual([CAD_NO, 'activity', rows[0].referenceNumber]);
  });

  it('use the absolute quantity of a sell', async () => {
    const { rows } = await buildActivityRows(CAD_NO, 'CAD', [[activity({ action: 'SELL', symbol: 'A', quantity: -3, netAmount: 30 })]]);
    expect(pendingIdFields(rows[0]).slice(2)).toEqual(['SELL', 'A', '3']);
    const { rows: noQty } = await buildActivityRows(CAD_NO, 'CAD', [[activity({ action: 'SELL', symbol: 'A', quantity: undefined, netAmount: 30 })]]);
    expect(pendingIdFields(noQty[0]).at(-1)).toBe('0');
  });
});

describe('processPendingOrder', () => {
  it('builds a pending row carrying the generated id', () => {
    const [pending] = normalizeOpenOrders([order()], 'CAD');
    expect(processPendingOrder({ ...pending, generatedId: 'tdwebbroker-tx:abc' })).toEqual({
      date: '2026-01-15', merchant: 'AAA', originalStatement: 'BUY 10 AAA (LIMIT @ 10, OPEN)', amount: -109.99,
      referenceNumber: 'tdwebbroker-tx:abc', isPending: true, pendingId: 'tdwebbroker-tx:abc', autoCategory: 'Buy',
    });
  });

  it('describes a market sell without an id yet', () => {
    const [pending] = normalizeOpenOrders([order({
      extendedTerms: { orderAction: 'SELL' }, orderEstimate: { principalValue: 50 }, orderStatus: '',
    })], 'CAD');
    expect(processPendingOrder(pending)).toMatchObject({
      originalStatement: 'SELL 10 AAA (order, open)', referenceNumber: '', pendingId: null, autoCategory: 'Sell', amount: 50,
    });
  });
});
