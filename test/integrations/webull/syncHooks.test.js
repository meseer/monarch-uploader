import { describe, it, expect, vi } from 'vitest';
import syncHooks from '../../../src/integrations/webull/sinks/monarch/syncHooks';

describe('webull syncHooks', () => {
  it('fetches and processes filled orders', async () => {
    const ts = new Date(2026, 4, 10, 12, 0, 0).getTime();
    const api = {
      getOrders: vi.fn(async () => [
        {
          id: 'ord-1',
          status: 'Filled',
          action: 'BUY',
          orderType: 'LMT',
          filledQuantity: '5',
          avgFilledPrice: '20.00',
          filledAmount: '100.00',
          fee: '0.00',
          filledTime0: ts,
          ticker: { symbol: 'FOO', name: 'Foo Inc', currencyCode: 'CAD' },
        },
        {
          id: '',
          status: 'Filled',
          action: 'BAD',
          filledAmount: '0',
        },
      ]),
      getFundingTransfers: vi.fn(async () => [
        {
          transferId: 'tr-1',
          direction: 'INCOMING',
          status: 'COMPLETED',
          amount: '500.00',
          currency: 'CAD',
          finishTime0: ts,
        },
      ]),
    };
    const onProgress = vi.fn();

    const fetched = await syncHooks.fetchTransactions(api, '1000001234', '2026-05-01', { onProgress });
    expect(onProgress).toHaveBeenCalledWith('Fetching Webull orders & funding...');
    expect(fetched.settled).toHaveLength(2);
    expect(fetched.pending).toEqual([]);
    expect(fetched.invalid).toHaveLength(1);

    const processed = syncHooks.processTransactions(fetched.settled, [], { includePending: false });
    expect(processed.settled).toHaveLength(2);
    expect(syncHooks.getSettledRefId(processed.settled[0])).toBe('ord-1');
    expect(syncHooks.getSettledRefId({})).toBe('');
    expect(syncHooks.getPendingRefId({})).toBe('');
    expect(syncHooks.getSettledAmount(processed.settled[0])).toBe(-100);
    expect(syncHooks.getSettledAmount({})).toBe(0);
    expect(await syncHooks.resolveCategories(processed.settled)).toBe(processed.settled);

    expect(syncHooks.buildTransactionNotes(processed.settled[0])).toBe('BUY 5 FOO (LMT @ 20, Filled)');
    expect(syncHooks.buildTransactionNotes(processed.settled[0], { storeTransactionDetailsInNotes: false }))
      .toBe('BUY 5 FOO (LMT @ 20, Filled)');
    expect(syncHooks.buildTransactionNotes(processed.settled[0], { storeTransactionDetailsInNotes: true }))
      .toContain('order ord-1');
  });

  it('builds reconstructed balance history and suggests start date from oldest activity or statement', async () => {
    expect(syncHooks.buildBalanceHistory({ currentBalance: null, invertBalance: true })).toBeNull();
    expect(syncHooks.buildBalanceHistory({
      currentBalance: 1000,
      metadata: { cashFlows: [{ date: '2026-05-14', amount: 200 }] },
      fromDate: '2026-05-13',
      invertBalance: true,
      today: '2026-05-15',
    })).toEqual([
      { date: '2026-05-13', amount: 800 },
      { date: '2026-05-14', amount: 1000 },
      { date: '2026-05-15', amount: 1000 },
    ]);

    // suggestStartDate picks earliest across orders, funding transfers, and monthly statements
    const tOrder = new Date(2026, 3, 10, 12, 0, 0).getTime();
    const apiWithActivity = {
      getOrders: vi.fn(async () => [{
        id: 'ord-1',
        status: 'Filled',
        action: 'BUY',
        filledAmount: '100',
        filledTime0: tOrder,
        ticker: { symbol: 'FOO', currencyCode: 'CAD' },
      }]),
      getFundingTransfers: vi.fn(async () => [{
        transferId: 'tr-1',
        direction: 'INCOMING',
        status: 'COMPLETED',
        amount: '500',
        finishTime: '2026-02-05',
      }]),
      getStatementDates: vi.fn(async () => ['2026-03']),
    };
    expect(await syncHooks.suggestStartDate(apiWithActivity, '1000001234')).toEqual({
      date: '2026-02-05',
      description: 'Date of the oldest transaction or funding activity',
    });

    // Picks earliest monthly statement when it predates the oldest trade/funding record
    const apiStmtEarlier = {
      getOrders: vi.fn(async () => [{
        id: 'ord-1',
        status: 'Filled',
        action: 'BUY',
        filledAmount: '100',
        filledTime0: tOrder,
        ticker: { symbol: 'FOO', currencyCode: 'CAD' },
      }]),
      getFundingTransfers: vi.fn(async () => { throw new Error('boom'); }),
      getStatementDates: vi.fn(async () => ['2026-01', '2025-12']),
    };
    expect(await syncHooks.suggestStartDate(apiStmtEarlier, '1000001234')).toEqual({
      date: '2025-12-01',
      description: 'Earliest available monthly statement',
    });

    // Returns null on API error
    const apiError = { getOrders: vi.fn(async () => { throw new Error('network'); }) };
    expect(await syncHooks.suggestStartDate(apiError, '1000001234')).toBeNull();
  });

  it('builds account entries', () => {
    expect(syncHooks.buildAccountEntry({
      accountId: '1000001234',
      secAccountId: '123456789012345678',
      customerType: 'CASH',
      accountType: 'CASH',
      currency: 'CAD',
      displayName: 'Webull Cash (1234)',
    })).toEqual({
      id: '1000001234',
      accountId: '1000001234',
      customerType: 'CASH',
      accountType: 'CASH',
      currency: 'CAD',
      nickname: 'Webull Cash (1234)',
      displayName: 'Webull Cash (1234)',
    });
  });
});
