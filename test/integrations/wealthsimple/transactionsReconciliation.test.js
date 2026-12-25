/**
 * Tests for Wealthsimple reconciliation:
 * - regenerateSettledNotes (notes regeneration via rules engine)
 * - reconcileWealthsimpleFetchedPending (Phase 2 settle flow)
 * - reconcilePendingTransactions (backward-compat wrapper)
 * - formatReconciliationMessage
 * - formatTransactionIdForNotes
 */

import {
  reconcileWealthsimpleFetchedPending,
  reconcilePendingTransactions,
  regenerateSettledNotes,
  getSettlementDate,
  formatReconciliationMessage,
  formatTransactionIdForNotes,
} from '../../../src/integrations/wealthsimple/sinks/monarch/transactionsReconciliation';

// ── Mocks ───────────────────────────────────────────────────

vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
  formatDate: vi.fn((d) => d.toISOString().split('T')[0]),
  formatAmount: (amount) => {
    if (amount === null || amount === undefined || isNaN(Number(amount))) return '0';
    return parseFloat(String(amount)).toString().replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  },
}));

vi.mock('../../../src/api/monarch', () => ({
  default: {
    getTagByName: vi.fn(),
    getTransactionsList: vi.fn(),
    updateTransaction: vi.fn(),
    setTransactionTags: vi.fn(),
    deleteTransaction: vi.fn(),
  },
}));

vi.mock('../../../src/integrations/wealthsimple/source/api', () => ({
  default: {
    fetchExtendedOrder: vi.fn(),
    fetchActivityByOrdersServiceOrderId: vi.fn(),
    fetchCryptoOrder: vi.fn(),
    fetchCorporateActionChildActivities: vi.fn(),
    fetchShortOptionPositionExpiryDetail: vi.fn(),
    fetchSecurity: vi.fn(),
    fetchCreditCardActivity: vi.fn(),
    fetchSpendTransactions: vi.fn(),
  },
}));

// Mock merchant mapper to avoid deep dependency chain (integrationCapabilities → config)
vi.mock('../../../src/mappers/merchant', () => ({
  applyMerchantMapping: vi.fn((name) => name),
}));

vi.mock('../../../src/mappers/category', () => ({
  resolveCategoryForTransaction: vi.fn(),
  getCategoryMappings: vi.fn(() => ({})),
}));

// Mock the shared Phase 1 for the convenience wrapper.
// Everything else (e.g. the pure computeSettledTagIds helper) keeps its real
// implementation so the settle path exercises the production tag logic.
vi.mock('../../../src/services/common/pendingReconciliation', async () => ({
  ...await vi.importActual('../../../src/services/common/pendingReconciliation'),
  fetchMonarchPendingTransactions: vi.fn(),
}));

// GM_getValue is mocked in test/setup.js, but override for getAccountNameById
global.GM_getValue = vi.fn(() => '[]');

import mockMonarchApi from '../../../src/api/monarch';
import mockWealthsimpleApi from '../../../src/integrations/wealthsimple/source/api';
import { fetchMonarchPendingTransactions } from '../../../src/services/common/pendingReconciliation';

beforeEach(() => {
  vi.clearAllMocks();
});

// ── Helpers ─────────────────────────────────────────────────

const makeMonarchTx = (id, notes, overrides = {}) => ({
  id,
  amount: -25.0,
  date: '2026-01-10',
  notes,
  tags: [{ id: 'tag-pending', name: 'Pending' }],
  ownedByUser: { id: 'user-1' },
  ...overrides,
});

const makeWsTx = (externalCanonicalId, overrides = {}) => ({
  externalCanonicalId,
  amount: 25.0,
  amountSign: 'negative',
  status: 'settled',
  type: 'SPEND',
  subType: 'PURCHASE',
  ...overrides,
});

const pendingTag = { id: 'tag-pending', name: 'Pending' };

// ── regenerateSettledNotes ───────────────────────────────────

describe('regenerateSettledNotes', () => {
  it('regenerates notes for a settled DIY_BUY LIMIT_ORDER with extended order data', async () => {
    const wsTx = {
      externalCanonicalId: 'order-abc123',
      type: 'DIY_BUY',
      subType: 'LIMIT_ORDER',
      amount: 330,
      currency: 'USD',
      assetSymbol: 'VFV',
      amountSign: 'negative',
    };

    mockWealthsimpleApi.fetchExtendedOrder.mockResolvedValue({
      orderType: 'BUY',
      submittedQuantity: 100,
      filledQuantity: 22,
      averageFilledPrice: 15,
      filledTotalFee: 0,
      limitPrice: 15.5,
      timeInForce: 'GTC',
    });

    const notes = await regenerateSettledNotes(wsTx);

    expect(notes).not.toBeNull();
    expect(notes).toContain('Filled 22');
    expect(notes).toContain('USD$15');
    expect(notes).toContain('USD$330');
    expect(mockWealthsimpleApi.fetchExtendedOrder).toHaveBeenCalledWith('order-abc123');
  });

  it('regenerates notes for a settled DIY_BUY MARKET_ORDER', async () => {
    const wsTx = {
      externalCanonicalId: 'order-def456',
      type: 'DIY_BUY',
      subType: 'MARKET_ORDER',
      amount: 452.3,
      currency: 'CAD',
      assetSymbol: 'XEQT',
      amountSign: 'negative',
    };

    mockWealthsimpleApi.fetchExtendedOrder.mockResolvedValue({
      orderType: 'BUY',
      submittedQuantity: 10,
      filledQuantity: 10,
      averageFilledPrice: 45.23,
      filledTotalFee: 0,
    });

    const notes = await regenerateSettledNotes(wsTx);

    expect(notes).not.toBeNull();
    expect(notes).toContain('Filled 10');
    expect(notes).toContain('CAD$45.23');
    expect(notes).toContain('CAD$452.3');
  });

  it('generates minimal notes when enrichment API fails', async () => {
    const wsTx = {
      externalCanonicalId: 'order-fail',
      type: 'DIY_BUY',
      subType: 'LIMIT_ORDER',
      amount: 100,
      currency: 'CAD',
      assetSymbol: 'VFV',
      amountSign: 'negative',
    };

    mockWealthsimpleApi.fetchExtendedOrder.mockRejectedValue(new Error('API error'));

    const notes = await regenerateSettledNotes(wsTx);

    // Should still produce notes (minimal, without enrichment)
    expect(notes).not.toBeNull();
    expect(notes).toContain('VFV');
  });

  it('generates minimal notes when enrichment returns null', async () => {
    const wsTx = {
      externalCanonicalId: 'order-null',
      type: 'DIY_SELL',
      subType: 'MARKET_ORDER',
      amount: 500,
      currency: 'USD',
      assetSymbol: 'AAPL',
      amountSign: 'positive',
    };

    mockWealthsimpleApi.fetchExtendedOrder.mockResolvedValue(null);

    const notes = await regenerateSettledNotes(wsTx);

    expect(notes).not.toBeNull();
    expect(notes).toContain('AAPL');
    expect(notes).toContain('USD$500');
  });

  it('regenerates dividend notes with amount data', async () => {
    const wsTx = {
      externalCanonicalId: 'div-123',
      canonicalId: 'can-123',
      type: 'DIVIDEND',
      subType: null,
      amount: 12.50,
      currency: 'CAD',
      assetSymbol: 'VFV',
      assetQuantity: 100,
      amountSign: 'positive',
    };

    const notes = await regenerateSettledNotes(wsTx);

    expect(notes).not.toBeNull();
    expect(notes).toContain('Dividend on VFV');
    expect(notes).toContain('CAD$12.5');
    // No enrichment API should be called for dividends
    expect(mockWealthsimpleApi.fetchExtendedOrder).not.toHaveBeenCalled();
  });

  it('returns null for transaction types with no notes (e.g., FEE)', async () => {
    const wsTx = {
      externalCanonicalId: 'fee-123',
      type: 'FEE',
      subType: 'SERVICE_FEE',
      amount: 5.0,
      currency: 'CAD',
      amountSign: 'negative',
    };

    const notes = await regenerateSettledNotes(wsTx);

    // FEE rule produces empty notes
    expect(notes).toBeNull();
  });

  it('returns null for unmatched transaction types', async () => {
    const wsTx = {
      externalCanonicalId: 'unknown-123',
      type: 'SOME_UNKNOWN_TYPE',
      subType: null,
      amount: 100,
      currency: 'CAD',
    };

    const notes = await regenerateSettledNotes(wsTx);

    expect(notes).toBeNull();
  });

  it('fetches managed order enrichment for MANAGED_BUY', async () => {
    const wsTx = {
      externalCanonicalId: 'order-managed-1',
      accountId: 'acct-123',
      type: 'MANAGED_BUY',
      subType: null,
      amount: 100,
      currency: 'CAD',
      assetSymbol: 'XEQT',
      assetName: 'iShares Core Equity ETF Portfolio',
      amountSign: 'negative',
    };

    mockWealthsimpleApi.fetchActivityByOrdersServiceOrderId.mockResolvedValue({
      quantity: 5,
      marketPrice: { amount: 20, currency: 'CAD' },
    });

    const notes = await regenerateSettledNotes(wsTx);

    expect(notes).not.toBeNull();
    expect(notes).toContain('XEQT');
    expect(mockWealthsimpleApi.fetchActivityByOrdersServiceOrderId).toHaveBeenCalledWith('acct-123', 'order-managed-1');
  });

  it('fetches crypto order enrichment for CRYPTO_BUY', async () => {
    const wsTx = {
      externalCanonicalId: 'order-crypto-1',
      type: 'CRYPTO_BUY',
      subType: 'MARKET_ORDER',
      amount: 50,
      currency: 'CAD',
      assetSymbol: 'BTC',
      amountSign: 'negative',
    };

    mockWealthsimpleApi.fetchCryptoOrder.mockResolvedValue({
      currency: 'CAD',
      quantity: 0.001,
      executedQuantity: 0.001,
      price: 50000,
      fee: 1.5,
      swapFee: 0,
      totalCost: 51.5,
      isCryptoOrderData: true,
    });

    const notes = await regenerateSettledNotes(wsTx);

    expect(notes).not.toBeNull();
    expect(notes).toContain('BTC');
    expect(mockWealthsimpleApi.fetchCryptoOrder).toHaveBeenCalledWith('order-crypto-1');
  });
});

// ── getSettlementDate ───────────────────────────────────────

describe('getSettlementDate', () => {
  it('returns payableDate for DIVIDEND transactions', () => {
    const wsTx = {
      type: 'DIVIDEND',
      externalCanonicalId: 'div-123',
      payableDate: '2026-02-15',
      occurredAt: '2026-02-10T12:00:00Z',
    };
    expect(getSettlementDate(wsTx, new Map())).toBe('2026-02-15');
  });

  it('falls back to occurredAt for DIVIDEND with no payableDate', () => {
    const wsTx = {
      type: 'DIVIDEND',
      externalCanonicalId: 'div-123',
      occurredAt: '2026-02-10T12:00:00Z',
    };
    expect(getSettlementDate(wsTx, new Map())).toBe('2026-02-10');
  });

  it('returns extendedOrder.filledAt for DIY_BUY when present in enrichment', () => {
    const wsTx = {
      type: 'DIY_BUY',
      externalCanonicalId: 'order-abc',
      occurredAt: '2026-01-05T12:00:00Z',
    };
    const enrichment = new Map([['order-abc', { filledAt: '2026-01-09T15:30:00Z' }]]);
    expect(getSettlementDate(wsTx, enrichment)).toBe('2026-01-09');
  });

  it('returns extendedOrder.filledAt for DIY_SELL when present', () => {
    const wsTx = {
      type: 'DIY_SELL',
      externalCanonicalId: 'order-xyz',
      occurredAt: '2026-01-05T12:00:00Z',
    };
    const enrichment = new Map([['order-xyz', { filledAt: '2026-01-08T10:00:00Z' }]]);
    expect(getSettlementDate(wsTx, enrichment)).toBe('2026-01-08');
  });

  it('returns extendedOrder.filledAt for OPTIONS_BUY when present', () => {
    const wsTx = {
      type: 'OPTIONS_BUY',
      externalCanonicalId: 'order-opt',
      occurredAt: '2026-01-05T12:00:00Z',
    };
    const enrichment = new Map([['order-opt', { filledAt: '2026-01-07T14:00:00Z' }]]);
    expect(getSettlementDate(wsTx, enrichment)).toBe('2026-01-07');
  });

  it('falls back to occurredAt for DIY orders when enrichment has no filledAt', () => {
    const wsTx = {
      type: 'DIY_BUY',
      externalCanonicalId: 'order-abc',
      occurredAt: '2026-01-05T12:00:00Z',
    };
    const enrichment = new Map([['order-abc', { orderType: 'BUY' /* no filledAt */ }]]);
    expect(getSettlementDate(wsTx, enrichment)).toBe('2026-01-05');
  });

  it('falls back to occurredAt for DIY orders when enrichment map is empty', () => {
    const wsTx = {
      type: 'DIY_BUY',
      externalCanonicalId: 'order-abc',
      occurredAt: '2026-01-05T12:00:00Z',
    };
    expect(getSettlementDate(wsTx, new Map())).toBe('2026-01-05');
  });

  it('uses occurredAt for MANAGED_BUY (managed orders do not have filledAt)', () => {
    const wsTx = {
      type: 'MANAGED_BUY',
      externalCanonicalId: 'order-managed',
      occurredAt: '2026-01-12T09:00:00Z',
    };
    const enrichment = new Map([['order-managed', { quantity: 5, isManagedOrderData: true }]]);
    expect(getSettlementDate(wsTx, enrichment)).toBe('2026-01-12');
  });

  it('uses occurredAt for CRYPTO_BUY', () => {
    const wsTx = {
      type: 'CRYPTO_BUY',
      externalCanonicalId: 'order-crypto',
      occurredAt: '2026-01-15T20:00:00Z',
    };
    expect(getSettlementDate(wsTx, new Map())).toBe('2026-01-15');
  });

  it('uses occurredAt for SPEND/credit card transactions', () => {
    const wsTx = {
      type: 'SPEND',
      subType: 'PURCHASE',
      externalCanonicalId: 'credit-transaction-abc',
      occurredAt: '2026-01-20T15:00:00Z',
    };
    expect(getSettlementDate(wsTx, new Map())).toBe('2026-01-20');
  });

  it('returns null when no date is available', () => {
    const wsTx = { type: 'SPEND' };
    expect(getSettlementDate(wsTx, new Map())).toBe(null);
  });
});

// ── reconcileWealthsimpleFetchedPending (Phase 2) ───────────

describe('reconcileWealthsimpleFetchedPending', () => {
  describe('settled transactions with notes regeneration', () => {
    it('updates notes with settled fill data for a LIMIT_BUY order', async () => {
      const monarchTx = makeMonarchTx(
        'mtx-1',
        'Limit order Buy 100 VFV @ 15.50 Limit GTC\nFilled 0 @ USD$0, fees: USD$0\nTotal USD$0\nws-tx:order-abc123',
        { amount: 0, date: '2026-01-05' },
      );

      mockMonarchApi.updateTransaction.mockResolvedValue({});
      mockMonarchApi.setTransactionTags.mockResolvedValue({});

      const wsTx = makeWsTx('order-abc123', {
        type: 'DIY_BUY',
        subType: 'LIMIT_ORDER',
        status: null,
        unifiedStatus: 'COMPLETED',
        amount: 330,
        currency: 'USD',
        assetSymbol: 'VFV',
        amountSign: 'negative',
      });

      mockWealthsimpleApi.fetchExtendedOrder.mockResolvedValue({
        orderType: 'BUY',
        submittedQuantity: 100,
        filledQuantity: 22,
        averageFilledPrice: 15,
        filledTotalFee: 0,
        limitPrice: 15.5,
        timeInForce: 'GTC',
      });

      const result = await reconcileWealthsimpleFetchedPending(
        pendingTag,
        [monarchTx],
        [wsTx],
        'SELF_DIRECTED_TFSA',
      );

      expect(result.settled).toBe(1);

      const notesUpdateCall = mockMonarchApi.updateTransaction.mock.calls[0];
      expect(notesUpdateCall[0]).toBe('mtx-1');
      const updatedNotes = notesUpdateCall[1].notes;
      expect(updatedNotes).toContain('Filled 22');
      expect(updatedNotes).toContain('USD$15');
      expect(updatedNotes).toContain('USD$330');
      expect(updatedNotes).not.toContain('ws-tx:');
    });

    it('does not update notes when regenerated notes match existing', async () => {
      const existingNotes = 'Dividend on VFV: CAD$12.50\nHoldings on record date: 100 shares';
      const monarchTx = makeMonarchTx(
        'mtx-2',
        `${existingNotes}\nws-tx:div-123`,
        { amount: 12.5 },
      );

      mockMonarchApi.updateTransaction.mockResolvedValue({});
      mockMonarchApi.setTransactionTags.mockResolvedValue({});

      const wsTx = makeWsTx('div-123', {
        type: 'DIVIDEND',
        subType: null,
        status: null,
        unifiedStatus: 'COMPLETED',
        amount: 12.5,
        currency: 'CAD',
        assetSymbol: 'VFV',
        assetQuantity: 100,
        amountSign: 'positive',
      });

      const result = await reconcileWealthsimpleFetchedPending(
        pendingTag,
        [monarchTx],
        [wsTx],
        'SELF_DIRECTED_TFSA',
      );

      expect(result.settled).toBe(1);

      const notesUpdateCall = mockMonarchApi.updateTransaction.mock.calls[0];
      const updatedNotes = notesUpdateCall[1].notes;
      expect(updatedNotes).toContain('Dividend on VFV');
      expect(updatedNotes).toContain('CAD$12.5');
    });

    it('removes "Expected dividends" line and replaces "Upcoming" with "Dividend" on settle', async () => {
      const pendingNotes = 'Upcoming dividend on ZHY\nExpected dividends: CAD$2.06\nHoldings on record date: 34.3537 shares\nGross dividend rate: CAD$0.06 per share\nws-tx:div-456';
      const monarchTx = makeMonarchTx(
        'mtx-div',
        pendingNotes,
        { amount: 0 },
      );

      mockMonarchApi.updateTransaction.mockResolvedValue({});
      mockMonarchApi.setTransactionTags.mockResolvedValue({});

      const wsTx = makeWsTx('div-456', {
        type: 'DIVIDEND',
        subType: 'CASH_DIVIDEND',
        status: null,
        unifiedStatus: 'COMPLETED',
        amount: 2.06,
        currency: 'CAD',
        assetSymbol: 'ZHY',
        assetQuantity: 34.3537,
        grossDividendRate: 0.06,
        amountSign: 'positive',
      });

      const result = await reconcileWealthsimpleFetchedPending(
        pendingTag,
        [monarchTx],
        [wsTx],
        'MANAGED_RESP',
      );

      expect(result.settled).toBe(1);

      const notesUpdateCall = mockMonarchApi.updateTransaction.mock.calls[0];
      const updatedNotes = notesUpdateCall[1].notes;
      // "Upcoming" should be replaced with "Dividend on"
      expect(updatedNotes).not.toContain('Upcoming');
      // "Expected dividends" line should be removed
      expect(updatedNotes).not.toContain('Expected dividends');
      // ws-tx ID should be removed
      expect(updatedNotes).not.toContain('ws-tx:');
    });

    it.each([
      'MANAGED_PORTFOLIO_RESP',
      'MANAGED_PORTFOLIO_RESP_FAMILY',
      'MANAGED_PORTFOLIO_JOINT_RESP',
      'MANAGED_PORTFOLIO_JOINT_RESP_FAMILY',
    ])('settles completed investment transaction via unifiedStatus for %s', async (accountType) => {
      const pendingNotes = 'Upcoming dividend on ZHY\nExpected dividends: CAD$2.06\nHoldings on record date: 34.3537 shares\nGross dividend rate: CAD$0.06 per share\nws-tx:div-456';
      const monarchTx = makeMonarchTx(
        'mtx-div-mp',
        pendingNotes,
        { amount: 0 },
      );

      mockMonarchApi.updateTransaction.mockResolvedValue({});
      mockMonarchApi.setTransactionTags.mockResolvedValue({});

      const wsTx = makeWsTx('div-456', {
        type: 'DIVIDEND',
        subType: 'CASH_DIVIDEND',
        status: null,
        unifiedStatus: 'COMPLETED',
        amount: 2.06,
        currency: 'CAD',
        assetSymbol: 'ZHY',
        assetQuantity: 34.3537,
        grossDividendRate: 0.06,
        amountSign: 'positive',
      });

      const result = await reconcileWealthsimpleFetchedPending(
        pendingTag,
        [monarchTx],
        [wsTx],
        accountType,
      );

      expect(result.settled).toBe(1);
    });

    it('updates date to extendedOrder.filledAt when limit order settles later', async () => {
      const monarchTx = makeMonarchTx(
        'mtx-date',
        'Limit order Buy 100 VFV @ 15.50 Limit GTC\nFilled 0 @ USD$0, fees: USD$0\nTotal USD$0\nws-tx:order-date-1',
        { amount: 0, date: '2026-01-05' },
      );

      mockMonarchApi.updateTransaction.mockResolvedValue({});
      mockMonarchApi.setTransactionTags.mockResolvedValue({});

      const wsTx = makeWsTx('order-date-1', {
        type: 'DIY_BUY',
        subType: 'LIMIT_ORDER',
        status: null,
        unifiedStatus: 'COMPLETED',
        amount: 330,
        currency: 'USD',
        assetSymbol: 'VFV',
        amountSign: 'negative',
        occurredAt: '2026-01-05T10:00:00Z',
      });

      mockWealthsimpleApi.fetchExtendedOrder.mockResolvedValue({
        orderType: 'BUY',
        submittedQuantity: 100,
        filledQuantity: 22,
        averageFilledPrice: 15,
        filledTotalFee: 0,
        limitPrice: 15.5,
        timeInForce: 'GTC',
        filledAt: '2026-01-09T15:30:00Z',
      });

      const result = await reconcileWealthsimpleFetchedPending(
        pendingTag,
        [monarchTx],
        [wsTx],
        'SELF_DIRECTED_TFSA',
      );

      expect(result.settled).toBe(1);

      const notesUpdateCall = mockMonarchApi.updateTransaction.mock.calls[0];
      expect(notesUpdateCall[0]).toBe('mtx-date');
      expect(notesUpdateCall[1].date).toBe('2026-01-09');

      // Enrichment should only be fetched once even though both notes & date use it
      expect(mockWealthsimpleApi.fetchExtendedOrder).toHaveBeenCalledTimes(1);
    });

    it('does not include date in update when settlement date equals current date', async () => {
      const monarchTx = makeMonarchTx(
        'mtx-same-date',
        'Some pending notes\nws-tx:credit-transaction-same',
        { amount: -25, date: '2026-01-10' },
      );

      mockMonarchApi.updateTransaction.mockResolvedValue({});
      mockMonarchApi.setTransactionTags.mockResolvedValue({});

      const wsTx = makeWsTx('credit-transaction-same', {
        status: 'settled',
        amount: 25,
        amountSign: 'negative',
        occurredAt: '2026-01-10T12:00:00Z',
      });

      const result = await reconcileWealthsimpleFetchedPending(
        pendingTag,
        [monarchTx],
        [wsTx],
        'CREDIT_CARD',
      );

      expect(result.settled).toBe(1);

      const notesUpdateCall = mockMonarchApi.updateTransaction.mock.calls[0];
      expect(notesUpdateCall[1].date).toBeUndefined();
    });

    it('updates date to payableDate when a pending dividend settles', async () => {
      const monarchTx = makeMonarchTx(
        'mtx-div-date',
        'Upcoming dividend on ZHY\nExpected dividends: CAD$2.06\nws-tx:div-future',
        { amount: 0, date: '2026-02-01' },
      );

      mockMonarchApi.updateTransaction.mockResolvedValue({});
      mockMonarchApi.setTransactionTags.mockResolvedValue({});

      const wsTx = makeWsTx('div-future', {
        type: 'DIVIDEND',
        subType: 'CASH_DIVIDEND',
        status: null,
        unifiedStatus: 'COMPLETED',
        amount: 2.06,
        currency: 'CAD',
        assetSymbol: 'ZHY',
        assetQuantity: 34.3537,
        amountSign: 'positive',
        payableDate: '2026-02-15',
        occurredAt: '2026-02-10T12:00:00Z',
      });

      const result = await reconcileWealthsimpleFetchedPending(
        pendingTag,
        [monarchTx],
        [wsTx],
        'MANAGED_RESP',
      );

      expect(result.settled).toBe(1);

      const notesUpdateCall = mockMonarchApi.updateTransaction.mock.calls[0];
      expect(notesUpdateCall[1].date).toBe('2026-02-15');
    });

    it('handles notes regeneration failure gracefully', async () => {
      const monarchTx = makeMonarchTx(
        'mtx-3',
        'Some pending notes\nws-tx:credit-transaction-xyz',
        { amount: -25 },
      );

      mockMonarchApi.updateTransaction.mockResolvedValue({});
      mockMonarchApi.setTransactionTags.mockResolvedValue({});

      const wsTx = makeWsTx('credit-transaction-xyz', {
        status: 'settled',
        amount: 25,
        amountSign: 'negative',
      });

      const result = await reconcileWealthsimpleFetchedPending(
        pendingTag,
        [monarchTx],
        [wsTx],
        'CREDIT_CARD',
      );

      expect(result.settled).toBe(1);
      expect(result.failed).toBe(0);
    });
  });

  describe('basic reconciliation flow', () => {
    it('settles a credit card transaction', async () => {
      mockMonarchApi.updateTransaction.mockResolvedValue({});
      mockMonarchApi.setTransactionTags.mockResolvedValue({});

      const result = await reconcileWealthsimpleFetchedPending(
        pendingTag,
        [makeMonarchTx('mtx-1', 'ws-tx:credit-transaction-abc123')],
        [makeWsTx('credit-transaction-abc123', { status: 'settled', amount: 25, amountSign: 'negative' })],
        'CREDIT_CARD',
      );

      expect(result.settled).toBe(1);
      expect(result.cancelled).toBe(0);
      expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith('mtx-1', []);
    });

    it('deletes when WS transaction not found', async () => {
      mockMonarchApi.deleteTransaction.mockResolvedValue({});

      const result = await reconcileWealthsimpleFetchedPending(
        pendingTag,
        [makeMonarchTx('mtx-1', 'ws-tx:credit-transaction-abc123')],
        // A non-empty feed: the pending id is genuinely absent, not merely unfetched
        [makeWsTx('credit-transaction-unrelated')],
        'CREDIT_CARD',
      );

      expect(result.cancelled).toBe(1);
      expect(mockMonarchApi.deleteTransaction).toHaveBeenCalledWith('mtx-1');
    });

    it('takes no action for transactions still pending', async () => {
      const result = await reconcileWealthsimpleFetchedPending(
        pendingTag,
        [makeMonarchTx('mtx-1', 'ws-tx:credit-transaction-abc123')],
        [makeWsTx('credit-transaction-abc123', { status: 'authorized' })],
        'CREDIT_CARD',
      );

      expect(result.settled).toBe(0);
      expect(result.cancelled).toBe(0);
      expect(mockMonarchApi.deleteTransaction).not.toHaveBeenCalled();
      expect(mockMonarchApi.updateTransaction).not.toHaveBeenCalled();
    });
  });

  describe('error handling', () => {
    it('counts failed on per-transaction errors', async () => {
      mockMonarchApi.deleteTransaction.mockRejectedValue(new Error('API error'));

      const result = await reconcileWealthsimpleFetchedPending(
        pendingTag,
        [makeMonarchTx('mtx-1', 'ws-tx:credit-transaction-abc123')],
        [makeWsTx('credit-transaction-unrelated')],
        'CREDIT_CARD',
      );

      expect(result.failed).toBe(1);
      expect(result.success).toBe(true);
    });
  });
});

// ── reconcilePendingTransactions (backward-compat wrapper) ──

describe('reconcilePendingTransactions', () => {
  it('returns noPendingTag when no Pending tag exists', async () => {
    fetchMonarchPendingTransactions.mockResolvedValue({
      noPendingTag: true,
      noPendingTransactions: false,
      pendingTag: null,
      monarchPendingTransactions: [],
    });

    const result = await reconcilePendingTransactions('monarch-acct-1', [], 90, 'CREDIT_CARD');

    expect(result.noPendingTag).toBe(true);
  });

  it('returns noPendingTransactions when no pending txs found', async () => {
    fetchMonarchPendingTransactions.mockResolvedValue({
      noPendingTag: false,
      noPendingTransactions: true,
      pendingTag: { id: 'tag-pending', name: 'Pending' },
      monarchPendingTransactions: [],
    });

    const result = await reconcilePendingTransactions('monarch-acct-1', [], 90, 'CREDIT_CARD');

    expect(result.noPendingTransactions).toBe(true);
  });

  it('delegates to reconcileWealthsimpleFetchedPending for Phase 2', async () => {
    const monarchTx = makeMonarchTx('mtx-1', 'ws-tx:credit-transaction-abc123');

    fetchMonarchPendingTransactions.mockResolvedValue({
      noPendingTag: false,
      noPendingTransactions: false,
      pendingTag: { id: 'tag-pending', name: 'Pending' },
      monarchPendingTransactions: [monarchTx],
    });

    mockMonarchApi.updateTransaction.mockResolvedValue({});
    mockMonarchApi.setTransactionTags.mockResolvedValue({});

    const wsTx = makeWsTx('credit-transaction-abc123', { status: 'settled', amount: 25, amountSign: 'negative' });

    const result = await reconcilePendingTransactions(
      'monarch-acct-1',
      [wsTx],
      90,
      'CREDIT_CARD',
    );

    expect(result.settled).toBe(1);
    expect(fetchMonarchPendingTransactions).toHaveBeenCalledWith('monarch-acct-1', 90);
  });
});

// ── formatTransactionIdForNotes ─────────────────────────────

describe('formatTransactionIdForNotes', () => {
  it('formats a transaction ID with prefix', () => {
    expect(formatTransactionIdForNotes('credit-transaction-abc123')).toBe('ws-tx:credit-transaction-abc123');
  });

  it('returns empty string for null/undefined', () => {
    expect(formatTransactionIdForNotes(null)).toBe('');
    expect(formatTransactionIdForNotes(undefined)).toBe('');
  });
});

// ── formatReconciliationMessage ─────────────────────────────

describe('formatReconciliationMessage', () => {
  it('returns "No pending transactions" for noPendingTag', () => {
    expect(formatReconciliationMessage({ noPendingTag: true })).toBe('No pending transactions');
  });

  it('returns "No pending transactions" for noPendingTransactions', () => {
    expect(formatReconciliationMessage({ noPendingTransactions: true })).toBe('No pending transactions');
  });

  it('returns "Nothing settled or cancelled" for all zeros', () => {
    expect(formatReconciliationMessage({ settled: 0, cancelled: 0, failed: 0 })).toBe('Nothing settled or cancelled');
  });

  it('formats settled and cancelled counts', () => {
    expect(formatReconciliationMessage({ settled: 2, cancelled: 1, failed: 0 })).toBe('2 settled, 1 cancelled');
  });

  it('includes failed count', () => {
    expect(formatReconciliationMessage({ settled: 1, cancelled: 0, failed: 2 })).toBe('1 settled, 2 failed');
  });
});

// ── Regression: pending → settled ID suffix change ──────────

describe('reconcileWealthsimpleFetchedPending — settled ID suffix change (regression)', () => {
  const WS_PENDING_ID = 'card-activity-00000000527000993851-VI-00-0306231535741989-QIRIAS';
  const WS_SETTLED_ID = `${WS_PENDING_ID}-0tk4pfcsob83`;

  beforeEach(() => {
    mockMonarchApi.updateTransaction.mockResolvedValue({});
    mockMonarchApi.setTransactionTags.mockResolvedValue({});
    mockMonarchApi.deleteTransaction.mockResolvedValue(true);
  });

  it('settles the pending Monarch transaction instead of deleting it when the WS ID gained a suffix', async () => {
    const monarchTx = makeMonarchTx('mtx-suffix', `PURCHASE / ws-tx:${WS_PENDING_ID}`, {
      amount: -50,
      merchant: { id: 'm-1', name: 'SQ *ACQUIRER' },
    });

    const settledWsTx = makeWsTx(WS_SETTLED_ID, {
      status: 'settled',
      amount: 52,
      amountSign: 'negative',
      spendMerchant: 'COFFEE SHOP',
      occurredAt: '2026-01-10T12:00:00Z',
    });

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [settledWsTx],
      'CREDIT_CARD',
    );

    expect(result.settled).toBe(1);
    expect(result.cancelled).toBe(0);
    expect(result.failed).toBe(0);
    expect(mockMonarchApi.deleteTransaction).not.toHaveBeenCalled();
    expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith('mtx-suffix', []);
  });

  it('returns the SETTLED ID in settledRefIds so the caller can dedup the settled version', async () => {
    const monarchTx = makeMonarchTx('mtx-refids', `ws-tx:${WS_PENDING_ID}`, { amount: -50 });
    const settledWsTx = makeWsTx(WS_SETTLED_ID, {
      status: 'settled',
      amount: 50,
      amountSign: 'negative',
      spendMerchant: 'COFFEE SHOP',
    });

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [settledWsTx],
      'CREDIT_CARD',
    );

    expect(result.settledRefIds).toEqual([WS_SETTLED_ID]);
  });

  it('updates the Monarch merchant name when the settled record has a different merchant', async () => {
    const monarchTx = makeMonarchTx('mtx-merchant', `ws-tx:${WS_PENDING_ID}`, {
      amount: -50,
      merchant: { id: 'm-1', name: 'SQ *ACQUIRER' },
    });

    const settledWsTx = makeWsTx(WS_SETTLED_ID, {
      status: 'settled',
      amount: 50,
      amountSign: 'negative',
      spendMerchant: 'COFFEE SHOP',
    });

    await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [settledWsTx],
      'CREDIT_CARD',
    );

    const merchantCall = mockMonarchApi.updateTransaction.mock.calls.find((call) => 'name' in call[1]);
    expect(merchantCall).toBeDefined();
    expect(merchantCall[0]).toBe('mtx-merchant');
    expect(merchantCall[1].name).toBe('COFFEE SHOP');
  });

  it('does not send a merchant update when the settled merchant already matches Monarch', async () => {
    const monarchTx = makeMonarchTx('mtx-same-merchant', `ws-tx:${WS_PENDING_ID}`, {
      amount: -50,
      merchant: { id: 'm-1', name: 'COFFEE SHOP' },
    });

    const settledWsTx = makeWsTx(WS_SETTLED_ID, {
      status: 'settled',
      amount: 50,
      amountSign: 'negative',
      spendMerchant: 'COFFEE SHOP',
    });

    await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [settledWsTx],
      'CREDIT_CARD',
    );

    const merchantCall = mockMonarchApi.updateTransaction.mock.calls.find((call) => 'name' in call[1]);
    expect(merchantCall).toBeUndefined();
  });

  it('still deletes truly cancelled pending transactions', async () => {
    const monarchTx = makeMonarchTx('mtx-cancelled', `ws-tx:${WS_PENDING_ID}`, { amount: -50 });

    const unrelatedWsTx = makeWsTx('card-activity-unrelated-ID', {
      status: 'settled',
      amount: 10,
      amountSign: 'negative',
      spendMerchant: 'OTHER',
    });

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [unrelatedWsTx],
      'CREDIT_CARD',
    );

    expect(result.cancelled).toBe(1);
    expect(result.settled).toBe(0);
    expect(mockMonarchApi.deleteTransaction).toHaveBeenCalledWith('mtx-cancelled');
  });

  it('takes no action when the suffixed WS transaction is still authorized', async () => {
    const monarchTx = makeMonarchTx('mtx-still-pending', `ws-tx:${WS_PENDING_ID}`, { amount: -50 });

    const stillPendingWsTx = makeWsTx(WS_SETTLED_ID, {
      status: 'authorized',
      amount: 50,
      amountSign: 'negative',
      spendMerchant: 'COFFEE SHOP',
    });

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [stillPendingWsTx],
      'CREDIT_CARD',
    );

    expect(result.settled).toBe(0);
    expect(result.cancelled).toBe(0);
    expect(mockMonarchApi.deleteTransaction).not.toHaveBeenCalled();
    expect(mockMonarchApi.updateTransaction).not.toHaveBeenCalled();
  });
});

// ── Foreign currency notes + tag on settle ──────────────────

describe('reconcileWealthsimpleFetchedPending — foreign currency on settle', () => {
  const WS_PENDING_ID = 'card-activity-00000000527000993851-VI-00-0306231535741989-QIRIAS';
  const WS_SETTLED_ID = `${WS_PENDING_ID}-0tk4pfcsob83`;

  /** Settled foreign card activity as returned by FetchCreditCardActivity */
  const FOREIGN_ACTIVITY = {
    id: WS_SETTLED_ID,
    status: 'settled',
    isForeign: true,
    originalAmount: '-29.29',
    originalCurrency: 'EUR',
    foreignAmount: -29,
    foreignCurrency: 'EUR',
    foreignExchangeRate: '1.610106',
    hasReward: true,
    rewardAmount: '0.94',
    rewardRate: '0.02',
  };

  const buildSettledCardTx = () => makeWsTx(WS_SETTLED_ID, {
    type: 'CREDIT_CARD',
    subType: 'PURCHASE',
    status: 'settled',
    amount: 47.16,
    amountSign: 'negative',
    spendMerchant: 'CAFE BERLIN',
    occurredAt: '2026-01-10T12:00:00Z',
  });

  beforeEach(() => {
    mockMonarchApi.updateTransaction.mockResolvedValue({});
    mockMonarchApi.setTransactionTags.mockResolvedValue({});
    mockMonarchApi.deleteTransaction.mockResolvedValue(true);
    mockMonarchApi.getTagByName.mockResolvedValue({ id: 'tag-eur', name: 'EUR' });
    mockWealthsimpleApi.fetchCreditCardActivity.mockResolvedValue(FOREIGN_ACTIVITY);
  });

  it('fetches card activity details for the settled credit card purchase', async () => {
    const monarchTx = makeMonarchTx('mtx-fx', `ws-tx:${WS_PENDING_ID}`, { amount: -47.16 });

    await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    expect(mockWealthsimpleApi.fetchCreditCardActivity).toHaveBeenCalledWith(WS_SETTLED_ID);
    // The batched spend API is 403 for credit cards and must not be used here
    expect(mockWealthsimpleApi.fetchSpendTransactions).not.toHaveBeenCalled();
  });

  it('adds FX notes to the settled Monarch transaction (regression: notes were lost on settle)', async () => {
    // The pending upload wrote no FX note (data did not exist yet), so the settle
    // step is the only opportunity to add it.
    const monarchTx = makeMonarchTx('mtx-fx-notes', `ws-tx:${WS_PENDING_ID}`, { amount: -47.16 });

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    expect(result.settled).toBe(1);

    const notesCall = mockMonarchApi.updateTransaction.mock.calls.find((call) => 'notes' in call[1]);
    expect(notesCall[1].notes).toContain('Amount: 29.29 EUR (rate: 1.610106)');
    expect(notesCall[1].notes).toContain('Rewards: 0.94 (rate: 2%)');
    expect(notesCall[1].notes).not.toContain('N/A');
  });

  it('applies the currency tag instead of clearing all tags', async () => {
    const monarchTx = makeMonarchTx('mtx-fx-tag', `ws-tx:${WS_PENDING_ID}`, { amount: -47.16 });

    await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    expect(mockMonarchApi.getTagByName).toHaveBeenCalledWith('EUR');
    expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith('mtx-fx-tag', ['tag-eur']);
  });

  it('clears tags when the currency tag does not exist in Monarch yet', async () => {
    mockMonarchApi.getTagByName.mockResolvedValue(null);
    const monarchTx = makeMonarchTx('mtx-no-tag', `ws-tx:${WS_PENDING_ID}`, { amount: -47.16 });

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    // The Pending tag must still be removed even when the currency tag is missing
    expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith('mtx-no-tag', []);
    expect(result.settled).toBe(1);
  });

  it('clears tags for a settled domestic purchase', async () => {
    mockWealthsimpleApi.fetchCreditCardActivity.mockResolvedValue({
      id: WS_SETTLED_ID,
      status: 'settled',
      isForeign: false,
      originalAmount: '-47.16',
      originalCurrency: 'CAD',
      hasReward: false,
    });

    const monarchTx = makeMonarchTx('mtx-domestic', `ws-tx:${WS_PENDING_ID}`, { amount: -47.16 });

    await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    expect(mockMonarchApi.getTagByName).not.toHaveBeenCalled();
    expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith('mtx-domestic', []);
  });

  it('still settles (clearing tags) when the card activity fetch returns null', async () => {
    mockWealthsimpleApi.fetchCreditCardActivity.mockResolvedValue(null);
    const monarchTx = makeMonarchTx('mtx-null-activity', `ws-tx:${WS_PENDING_ID}`, { amount: -47.16 });

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    expect(result.settled).toBe(1);
    expect(result.failed).toBe(0);
    expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith('mtx-null-activity', []);
  });

  it('uses the spend API (not card activity) for a CASH SPEND/PREPAID transaction', async () => {
    mockWealthsimpleApi.fetchSpendTransactions.mockResolvedValue(new Map([
      ['spend-tx-1', {
        isForeign: true,
        foreignAmount: 84.28,
        foreignCurrency: 'USD',
        foreignExchangeRate: 1.3622,
        hasReward: false,
      }],
    ]));
    mockMonarchApi.getTagByName.mockResolvedValue({ id: 'tag-usd', name: 'USD' });

    const monarchTx = makeMonarchTx('mtx-cash-fx', 'ws-tx:spend-tx-1', { amount: -114.81 });

    const settledSpendTx = makeWsTx('spend-tx-1', {
      accountId: 'ca-cash-abc',
      type: 'SPEND',
      subType: 'PREPAID',
      status: 'settled',
      amount: 114.81,
      amountSign: 'negative',
      spendMerchant: 'US STORE',
      occurredAt: '2026-01-10T12:00:00Z',
    });

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [settledSpendTx],
      'CASH',
    );

    expect(result.settled).toBe(1);
    expect(mockWealthsimpleApi.fetchSpendTransactions).toHaveBeenCalledWith('ca-cash-abc', ['spend-tx-1']);
    expect(mockWealthsimpleApi.fetchCreditCardActivity).not.toHaveBeenCalled();

    const notesCall = mockMonarchApi.updateTransaction.mock.calls.find((call) => 'notes' in call[1]);
    expect(notesCall[1].notes).toContain('Amount: 84.28 USD (rate: 1.3622)');
    expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith('mtx-cash-fx', ['tag-usd']);
  });
});

// ── User tags preserved on settle (regression) ──────────────

/**
 * Regression coverage for tags being wiped when a pending transaction settled.
 *
 * `setTransactionTags` replaces the whole tag list, so the settle step used to
 * send `[]` (domestic) or `[currencyTag]` (foreign) and silently discarded every
 * tag the user had applied while the transaction was pending.
 */
describe('reconcileWealthsimpleFetchedPending — user tags preserved on settle', () => {
  const WS_PENDING_ID = 'card-activity-00000000527000993851-VI-00-0306231535741989-QIRIAS';
  const WS_SETTLED_ID = `${WS_PENDING_ID}-0tk4pfcsob83`;

  const FOREIGN_ACTIVITY = {
    id: WS_SETTLED_ID,
    status: 'settled',
    isForeign: true,
    originalAmount: '-29.29',
    originalCurrency: 'EUR',
    foreignAmount: -29,
    foreignCurrency: 'EUR',
    foreignExchangeRate: '1.610106',
    hasReward: true,
    rewardAmount: '0.94',
    rewardRate: '0.02',
  };

  const DOMESTIC_ACTIVITY = {
    id: WS_SETTLED_ID,
    status: 'settled',
    isForeign: false,
    originalAmount: '-47.16',
    originalCurrency: 'CAD',
    hasReward: false,
  };

  const buildSettledCardTx = () => makeWsTx(WS_SETTLED_ID, {
    type: 'CREDIT_CARD',
    subType: 'PURCHASE',
    status: 'settled',
    amount: 47.16,
    amountSign: 'negative',
    spendMerchant: 'CAFE BERLIN',
    occurredAt: '2026-01-10T12:00:00Z',
  });

  /** Pending Monarch tx carrying both the Pending tag and user-applied tags */
  const makeTaggedMonarchTx = (id, extraTags) => makeMonarchTx(id, `ws-tx:${WS_PENDING_ID}`, {
    amount: -47.16,
    tags: [{ id: 'tag-pending', name: 'Pending' }, ...extraTags],
  });

  beforeEach(() => {
    mockMonarchApi.updateTransaction.mockResolvedValue({});
    mockMonarchApi.setTransactionTags.mockResolvedValue({});
    mockMonarchApi.deleteTransaction.mockResolvedValue(true);
    mockMonarchApi.getTagByName.mockResolvedValue({ id: 'tag-eur', name: 'EUR' });
    mockWealthsimpleApi.fetchCreditCardActivity.mockResolvedValue(FOREIGN_ACTIVITY);
  });

  it('keeps a user tag and adds the currency tag for a settled foreign purchase', async () => {
    const monarchTx = makeTaggedMonarchTx('mtx-fx-user-tag', [
      { id: 'tag-reimbursable', name: 'Reimbursable' },
    ]);

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    expect(result.settled).toBe(1);
    expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith(
      'mtx-fx-user-tag',
      ['tag-reimbursable', 'tag-eur'],
    );
  });

  it('keeps multiple user tags on a settled foreign purchase', async () => {
    const monarchTx = makeTaggedMonarchTx('mtx-fx-multi-tag', [
      { id: 'tag-reimbursable', name: 'Reimbursable' },
      { id: 'tag-travel', name: 'Travel' },
    ]);

    await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith(
      'mtx-fx-multi-tag',
      ['tag-reimbursable', 'tag-travel', 'tag-eur'],
    );
  });

  it('keeps a user tag on a settled DOMESTIC purchase (was wiped to [])', async () => {
    mockWealthsimpleApi.fetchCreditCardActivity.mockResolvedValue(DOMESTIC_ACTIVITY);

    const monarchTx = makeTaggedMonarchTx('mtx-domestic-user-tag', [
      { id: 'tag-reimbursable', name: 'Reimbursable' },
    ]);

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    expect(result.settled).toBe(1);
    expect(mockMonarchApi.getTagByName).not.toHaveBeenCalled();
    expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith(
      'mtx-domestic-user-tag',
      ['tag-reimbursable'],
    );
  });

  it('keeps user tags when the currency tag does not exist in Monarch yet', async () => {
    mockMonarchApi.getTagByName.mockResolvedValue(null);

    const monarchTx = makeTaggedMonarchTx('mtx-missing-currency-tag', [
      { id: 'tag-reimbursable', name: 'Reimbursable' },
    ]);

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    expect(result.settled).toBe(1);
    // Pending is still removed, and the user tag survives the missing currency tag
    expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith(
      'mtx-missing-currency-tag',
      ['tag-reimbursable'],
    );
  });

  it('does not duplicate the currency tag when re-settling an already-tagged transaction', async () => {
    // Idempotency: a later sync may re-process a transaction that already
    // carries the currency tag (e.g. a previous run failed after tagging).
    const monarchTx = makeTaggedMonarchTx('mtx-idempotent-tag', [
      { id: 'tag-eur', name: 'EUR' },
    ]);

    await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith(
      'mtx-idempotent-tag',
      ['tag-eur'],
    );
  });

  it('keeps a user tag on a settled CASH SPEND/PREPAID transaction', async () => {
    mockWealthsimpleApi.fetchSpendTransactions.mockResolvedValue(new Map([
      ['spend-tx-1', {
        isForeign: true,
        foreignAmount: 84.28,
        foreignCurrency: 'USD',
        foreignExchangeRate: 1.3622,
        hasReward: false,
      }],
    ]));
    mockMonarchApi.getTagByName.mockResolvedValue({ id: 'tag-usd', name: 'USD' });

    const monarchTx = makeMonarchTx('mtx-cash-user-tag', 'ws-tx:spend-tx-1', {
      amount: -114.81,
      tags: [
        { id: 'tag-pending', name: 'Pending' },
        { id: 'tag-shared', name: 'Shared' },
      ],
    });

    const settledSpendTx = makeWsTx('spend-tx-1', {
      accountId: 'ca-cash-abc',
      type: 'SPEND',
      subType: 'PREPAID',
      status: 'settled',
      amount: 114.81,
      amountSign: 'negative',
      spendMerchant: 'US STORE',
      occurredAt: '2026-01-10T12:00:00Z',
    });

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [settledSpendTx],
      'CASH',
    );

    expect(result.settled).toBe(1);
    expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith(
      'mtx-cash-user-tag',
      ['tag-shared', 'tag-usd'],
    );
  });

  it('still removes only the Pending tag when it is the sole tag', async () => {
    mockWealthsimpleApi.fetchCreditCardActivity.mockResolvedValue(DOMESTIC_ACTIVITY);

    const monarchTx = makeTaggedMonarchTx('mtx-pending-only', []);

    await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    expect(mockMonarchApi.setTransactionTags).toHaveBeenCalledWith('mtx-pending-only', []);
  });
});

// ── User notes preserved on settle (regression) ─────────────

describe('reconcileWealthsimpleFetchedPending — user notes preserved on settle', () => {
  const WS_PENDING_ID = 'card-activity-00000000527000993851-VI-00-0306231535741989-QIRIAS';
  const WS_SETTLED_ID = `${WS_PENDING_ID}-0tk4pfcsob83`;

  const FOREIGN_ACTIVITY = {
    id: WS_SETTLED_ID,
    status: 'settled',
    isForeign: true,
    originalAmount: '-29.29',
    originalCurrency: 'EUR',
    foreignAmount: -29,
    foreignCurrency: 'EUR',
    foreignExchangeRate: '1.610106',
    hasReward: true,
    rewardAmount: '0.94',
    rewardRate: '0.02',
  };

  const buildSettledCardTx = () => makeWsTx(WS_SETTLED_ID, {
    type: 'CREDIT_CARD',
    subType: 'PURCHASE',
    status: 'settled',
    amount: 47.16,
    amountSign: 'negative',
    spendMerchant: 'CAFE BERLIN',
    occurredAt: '2026-01-10T12:00:00Z',
  });

  const getNotesUpdate = () => {
    const call = mockMonarchApi.updateTransaction.mock.calls.find((c) => 'notes' in c[1]);
    return call[1].notes;
  };

  beforeEach(() => {
    mockMonarchApi.updateTransaction.mockResolvedValue({});
    mockMonarchApi.setTransactionTags.mockResolvedValue({});
    mockMonarchApi.deleteTransaction.mockResolvedValue(true);
    mockMonarchApi.getTagByName.mockResolvedValue({ id: 'tag-eur', name: 'EUR' });
    mockWealthsimpleApi.fetchCreditCardActivity.mockResolvedValue(FOREIGN_ACTIVITY);
  });

  it('keeps a user memo added to a pending foreign credit card transaction', async () => {
    const monarchTx = makeMonarchTx(
      'mtx-user-note',
      `Gift for Anna\nws-tx:${WS_PENDING_ID}`,
      { amount: -47.16 },
    );

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    expect(result.settled).toBe(1);

    const notes = getNotesUpdate();
    // User memo survives...
    expect(notes).toContain('Gift for Anna');
    // ...the ws-tx marker is gone...
    expect(notes).not.toContain('ws-tx:');
    // ...and the automated FX block is appended AFTER the user content
    expect(notes).toContain('Amount: 29.29 EUR (rate: 1.610106)');
    expect(notes.indexOf('Gift for Anna')).toBeLessThan(notes.indexOf('Amount: 29.29 EUR'));
  });

  it('keeps a multi-line user memo', async () => {
    const monarchTx = makeMonarchTx(
      'mtx-multiline-note',
      `Gift for Anna\nSplit with Bob\nws-tx:${WS_PENDING_ID}`,
      { amount: -47.16 },
    );

    await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    const notes = getNotesUpdate();
    expect(notes).toContain('Gift for Anna');
    expect(notes).toContain('Split with Bob');
    expect(notes).toContain('Rewards: 0.94 (rate: 2%)');
  });

  it('keeps a user memo written after the transaction-type prefix form', async () => {
    const monarchTx = makeMonarchTx(
      'mtx-prefixed-note',
      `Reimburse from work\nPURCHASE / ws-tx:${WS_PENDING_ID}`,
      { amount: -47.16 },
    );

    await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    const notes = getNotesUpdate();
    expect(notes).toContain('Reimburse from work');
    expect(notes).not.toContain('ws-tx:');
    expect(notes).toContain('Amount: 29.29 EUR (rate: 1.610106)');
  });

  it('does not duplicate the automated FX block when it is already present', async () => {
    // Simulates a re-run where a previous settle wrote the FX block but the tag
    // removal did not land, so the transaction is still tagged Pending.
    const monarchTx = makeMonarchTx(
      'mtx-idempotent',
      `Gift for Anna\n\nAmount: 29.29 EUR (rate: 1.610106)\nRewards: 0.94 (rate: 2%)\nws-tx:${WS_PENDING_ID}`,
      { amount: -47.16 },
    );

    await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [buildSettledCardTx()],
      'CREDIT_CARD',
    );

    const notes = getNotesUpdate();
    expect(notes).toContain('Gift for Anna');
    expect(notes.match(/Amount: 29\.29 EUR/g)).toHaveLength(1);
    expect(notes.match(/Rewards: 0\.94/g)).toHaveLength(1);
  });

  it('keeps a user memo on a settled CASH SPEND/PREPAID foreign transaction', async () => {
    mockWealthsimpleApi.fetchSpendTransactions.mockResolvedValue(new Map([
      ['spend-tx-note', {
        isForeign: true,
        foreignAmount: 84.28,
        foreignCurrency: 'USD',
        foreignExchangeRate: 1.3622,
        hasReward: false,
      }],
    ]));
    mockMonarchApi.getTagByName.mockResolvedValue({ id: 'tag-usd', name: 'USD' });

    const monarchTx = makeMonarchTx(
      'mtx-cash-user-note',
      'Conference travel\nws-tx:spend-tx-note',
      { amount: -114.81 },
    );

    const settledSpendTx = makeWsTx('spend-tx-note', {
      accountId: 'ca-cash-abc',
      type: 'SPEND',
      subType: 'PREPAID',
      status: 'settled',
      amount: 114.81,
      amountSign: 'negative',
      spendMerchant: 'US STORE',
      occurredAt: '2026-01-10T12:00:00Z',
    });

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [settledSpendTx],
      'CASH',
    );

    expect(result.settled).toBe(1);

    const notes = getNotesUpdate();
    expect(notes).toContain('Conference travel');
    expect(notes).toContain('Amount: 84.28 USD (rate: 1.3622)');
  });

  it('keeps a user memo on a settled investment order and refreshes the fill values', async () => {
    const monarchTx = makeMonarchTx(
      'mtx-order-note',
      'Retirement top-up\nFilled 0 @ USD$0, fees: USD$0\nTotal USD$0\nws-tx:order-note-1',
      { amount: 0, date: '2026-01-05' },
    );

    mockWealthsimpleApi.fetchExtendedOrder.mockResolvedValue({
      orderType: 'BUY',
      submittedQuantity: 100,
      filledQuantity: 22,
      averageFilledPrice: 15,
      filledTotalFee: 0,
      limitPrice: 15.5,
      timeInForce: 'GTC',
    });

    const wsTx = makeWsTx('order-note-1', {
      type: 'DIY_BUY',
      subType: 'LIMIT_ORDER',
      status: null,
      unifiedStatus: 'COMPLETED',
      amount: 330,
      currency: 'USD',
      assetSymbol: 'VFV',
      amountSign: 'negative',
      occurredAt: '2026-01-05T10:00:00Z',
    });

    const result = await reconcileWealthsimpleFetchedPending(
      pendingTag,
      [monarchTx],
      [wsTx],
      'SELF_DIRECTED_TFSA',
    );

    expect(result.settled).toBe(1);

    const notes = getNotesUpdate();
    expect(notes).toContain('Retirement top-up');
    expect(notes).toContain('Filled 22');
    // Stale pending fill values must not linger
    expect(notes).not.toContain('Filled 0 @');
    expect(notes).not.toContain('Total USD$0');
  });
});
