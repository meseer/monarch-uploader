import { describe, it, expect, vi } from 'vitest';
import { deflateSync } from 'node:zlib';
import source from '../../../src/integrations/webull/source/accountSource';
import syncHooks from '../../../src/integrations/webull/sinks/monarch/syncHooks';
import { useSource } from '../../helpers/accountSource';

const { fetchTransactions } = useSource(source, syncHooks);

/** Build a tiny synthetic redesigned statement PDF ArrayBuffer for syncHooks tests. */
function makeSyntheticStatementPdf() {
  const stream = [
    'BT',
    '1 0 0 1 406 750 Tm (Portfolio Statement) Tj',
    '1 0 0 1 406 724 Tm (As of May 31, 2026) Tj',
    '1 0 0 1 72 612 Tm (Portfolio Summary) Tj',
    '1 0 0 1 47 559 Tm (Cash) Tj',
    '1 0 0 1 151 559 Tm (CAD) Tj',
    '1 0 0 1 256 559 Tm (1000001234) Tj',
    '1 0 0 1 528 559 Tm (1,500.00) Tj',
    '1 0 0 1 69 437 Tm (Asset Allocation) Tj',
    '1 0 0 1 47 380 Tm (Cash Account CAD/USD Summary - 1000001234) Tj',
    '1 0 0 1 68 350 Tm (Activities - CAD) Tj',
    '1 0 0 1 47 320 Tm (01 May) Tj',
    '1 0 0 1 98 320 Tm (01 May) Tj',
    '1 0 0 1 149 320 Tm (Interest) Tj',
    '1 0 0 1 211 320 Tm (Credit Interest 202604) Tj',
    '1 0 0 1 549 320 Tm (3.25) Tj',
    '1 0 0 1 47 305 Tm (10 May) Tj',
    '1 0 0 1 98 305 Tm (10 May) Tj',
    '1 0 0 1 149 305 Tm (Transfer In) Tj',
    '1 0 0 1 211 305 Tm (Transfer In) Tj',
    '1 0 0 1 533 305 Tm (500.00) Tj',
    '1 0 0 1 211 290 Tm (Closing Cash Balance) Tj',
    'ET',
  ].join('\n');
  const deflated = deflateSync(Buffer.from(stream, 'latin1'));
  const buf = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n', 'latin1'),
    deflated,
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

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
      listStatements: vi.fn(async () => [
        { id: 'stmt-may', date: '2026-05', showName: '2026-05(1)' },
        { id: 'stmt-old', date: '2025-12', showName: '2025-12(1)' },
      ]),
      downloadStatementPdf: vi.fn(async () => makeSyntheticStatementPdf()),
    };
    const onProgress = vi.fn();

    const fetched = await fetchTransactions(api, '1000001234', '2026-05-01', { onProgress });
    expect(onProgress).toHaveBeenCalledWith('Fetching Webull orders & funding...');
    expect(onProgress).toHaveBeenCalledWith('Checking Webull monthly statements...');
    expect(onProgress).toHaveBeenCalledWith('Parsing Webull statement 1 of 1 (2026-05(1))...');
    // 1 order + 1 funding transfer + 1 statement interest (duplicate 500.00 statement transfer deduped!)
    expect(fetched.settled).toHaveLength(3);
    expect(fetched.metadata.checkpoints).toEqual([{ date: '2026-05-31', amount: 1500 }]);
    expect(api.downloadStatementPdf).toHaveBeenCalledTimes(1);
    expect(fetched.pending).toEqual([]);
    expect(fetched.invalid).toHaveLength(1);

    const processed = syncHooks.processTransactions(fetched.settled, [], { includePending: false });
    expect(processed.settled).toHaveLength(3);
    const tradeTx = processed.settled.find((tx) => tx.referenceNumber === 'ord-1');
    expect(syncHooks.getSettledRefId(tradeTx)).toBe('ord-1');
    expect(syncHooks.getSettledRefId({})).toBe('');
    expect(syncHooks.getPendingRefId({})).toBe('');
    expect(syncHooks.getSettledAmount(tradeTx)).toBe(-100);
    expect(syncHooks.getSettledAmount({})).toBe(0);
    expect(await syncHooks.resolveCategories(processed.settled)).toBe(processed.settled);

    expect(syncHooks.buildTransactionNotes(tradeTx)).toBe('BUY 5 FOO (LMT @ 20, Filled)');
    expect(syncHooks.buildTransactionNotes(tradeTx, { storeTransactionDetailsInNotes: false })).toBe(
      'BUY 5 FOO (LMT @ 20, Filled)',
    );
    expect(syncHooks.buildTransactionNotes(tradeTx, { storeTransactionDetailsInNotes: true })).toContain('order ord-1');
  });

  it('builds reconstructed balance history and suggests start date from oldest activity or statement', async () => {
    expect(syncHooks.buildBalanceHistory({ currentBalance: null, invertBalance: true })).toBeNull();
    expect(
      syncHooks.buildBalanceHistory({
        currentBalance: 1000,
        metadata: { cashFlows: [{ date: '2026-05-14', amount: 200 }] },
        fromDate: '2026-05-13',
        invertBalance: true,
        today: '2026-05-15',
      }),
    ).toEqual([
      { date: '2026-05-13', amount: 800 },
      { date: '2026-05-14', amount: 1000 },
      { date: '2026-05-15', amount: 1000 },
    ]);

    // suggestStartDate picks earliest across orders, funding transfers, and monthly statements
    const tOrder = new Date(2026, 3, 10, 12, 0, 0).getTime();
    const apiWithActivity = {
      getOrders: vi.fn(async () => [
        {
          id: 'ord-1',
          status: 'Filled',
          action: 'BUY',
          filledAmount: '100',
          filledTime0: tOrder,
          ticker: { symbol: 'FOO', currencyCode: 'CAD' },
        },
      ]),
      getFundingTransfers: vi.fn(async () => [
        {
          transferId: 'tr-1',
          direction: 'INCOMING',
          status: 'COMPLETED',
          amount: '500',
          finishTime: '2026-02-05',
        },
      ]),
      getStatementDates: vi.fn(async () => ['2026-03']),
    };
    expect(await source.suggestStartDate(apiWithActivity, '1000001234')).toEqual({
      date: '2026-02-05',
      description: 'Date of the oldest transaction or funding activity',
    });

    // Picks earliest monthly statement when it predates the oldest trade/funding record
    const apiStmtEarlier = {
      getOrders: vi.fn(async () => [
        {
          id: 'ord-1',
          status: 'Filled',
          action: 'BUY',
          filledAmount: '100',
          filledTime0: tOrder,
          ticker: { symbol: 'FOO', currencyCode: 'CAD' },
        },
      ]),
      getFundingTransfers: vi.fn(async () => {
        throw new Error('boom');
      }),
      getStatementDates: vi.fn(async () => ['2026-01', '2025-12']),
    };
    expect(await source.suggestStartDate(apiStmtEarlier, '1000001234')).toEqual({
      date: '2025-12-01',
      description: 'Earliest available monthly statement',
    });

    // Returns null on API error
    const apiError = {
      getOrders: vi.fn(async () => {
        throw new Error('network');
      }),
    };
    expect(await source.suggestStartDate(apiError, '1000001234')).toBeNull();
  });

  it('reports unrecognized PDF format and statement download errors without breaking the sync', async () => {
    const unknownPdf = new TextEncoder().encode(
      '%PDF-1.4\n1 0 obj\n<< >>\nstream\nBT 1 0 0 1 10 10 Tm (Unknown Layout) Tj ET\nendstream\nendobj\n%%EOF',
    ).buffer;
    const onProgress = vi.fn();

    const apiMixed = {
      getOrders: vi.fn(async () => []),
      getFundingTransfers: vi.fn(async () => []),
      listStatements: vi.fn(async () => [
        { id: 's-unknown', date: '2026-06', showName: '2026-06(1)' },
        { id: 's-fail', date: '2026-07', showName: '2026-07(1)' },
      ]),
      downloadStatementPdf: vi.fn(async (_acct, id) => {
        if (id === 's-fail') throw new Error('HTTP 500');
        return unknownPdf;
      }),
    };

    const resMixed = await fetchTransactions(apiMixed, '1000001234', '2026-06-01', { onProgress });
    expect(resMixed.settled).toEqual([]);
    expect(resMixed.invalid).toHaveLength(2);
    expect(resMixed.invalid[0].reasons[0]).toMatch(/Unrecognized Webull PDF statement format/i);
    expect(resMixed.invalid[1].reasons[0]).toMatch(/Could not parse Webull PDF statement.*HTTP 500/i);

    const apiListFail = {
      getOrders: vi.fn(async () => []),
      getFundingTransfers: vi.fn(async () => []),
      listStatements: vi.fn(async () => {
        throw new Error('session expired');
      }),
      downloadStatementPdf: vi.fn(),
    };
    const resListFail = await fetchTransactions(apiListFail, '1000001234', '2026-06-01', { onProgress });
    expect(resListFail.settled).toEqual([]);
    expect(resListFail.invalid).toHaveLength(1);
    expect(resListFail.invalid[0].reasons[0]).toMatch(/Could not fetch Webull monthly statements.*session expired/i);

    const resEmptyList = await fetchTransactions(
      {
        getOrders: vi.fn(async () => []),
        getFundingTransfers: vi.fn(async () => []),
        listStatements: vi.fn(async () => []),
        downloadStatementPdf: vi.fn(),
      },
      '1000001234',
      '2026-06-01',
      { onProgress },
    );
    expect(resEmptyList.invalid).toEqual([]);
  });

  it('gives each sink its own days of what was loaded once', async () => {
    const order = (id, day) => ({
      id,
      status: 'Filled',
      action: id ? 'BUY' : 'ODD',
      filledQuantity: '1',
      filledAmount: '10',
      filledTime0: new Date(2026, 4, day, 12).getTime(),
      ticker: { symbol: 'FOO' },
    });
    const api = {
      getOrders: vi.fn(async () => [order('new', 20), order('old', 2), order('', 1)]),
      getFundingTransfers: vi.fn(async () => []),
      getAssetsSummary: vi.fn(async () => ({
        capital: { netLiquidationValue: '70', currencyCapital: [{ currency: 'CAD', totalCash: '70' }] },
        positions: [],
      })),
      listStatements: vi.fn(async () => [{ id: 's', date: '2026-04' }]),
      downloadStatementPdf: vi.fn(async () => {
        throw new Error('down');
      }),
    };
    const reader = source.open(api, { accountId: '1000001234', displayName: 'W', known: {} });
    const data = await reader.load('2026-04-01', { onProgress: vi.fn() });
    expect(await data.rows('2026-05-10')).toMatchObject({ settled: [{ referenceNumber: 'new' }], invalid: [] });
    const all = await data.rows('2026-04-01');
    expect(all.settled).toHaveLength(2);
    expect(all.invalid).toHaveLength(2);
    expect(data.balance()).toBe(70);
    expect(syncHooks.preparePositions(await data.positions())).toMatchObject([{ kind: 'cash', quantity: 70 }]);
    expect(await data.toFacts('2026-04-01')).toMatchObject({ complete: false, holdings: { positions: [{}] } });
    Object.values(api).forEach((call) => expect(call).toHaveBeenCalledTimes(1));
  });

  it('downloads no statement when the orders could not be loaded', async () => {
    const api = {
      getOrders: vi.fn(async () => {
        throw new Error('orders down');
      }),
      getFundingTransfers: vi.fn(async () => []),
      getAssetsSummary: vi.fn(async () => ({
        capital: { netLiquidationValue: '70', currencyCapital: [] },
        positions: [],
      })),
      listStatements: vi.fn(async () => []),
    };
    const reader = source.open(api, { accountId: '1000001234', displayName: 'W', known: {} });
    const data = await reader.load('2026-04-01', { onProgress: vi.fn() });
    await expect(data.rows('2026-04-01')).rejects.toThrow('orders down');
    await expect(data.toFacts('2026-04-01')).rejects.toThrow('orders down');
    expect(data.balance()).toBe(70);
    expect(api.listStatements).not.toHaveBeenCalled();
  });

  it('builds account entries', () => {
    expect(
      syncHooks.buildAccountEntry({
        accountId: '1000001234',
        secAccountId: '123456789012345678',
        customerType: 'CASH',
        accountType: 'CASH',
        currency: 'CAD',
        displayName: 'Webull Cash (1234)',
      }),
    ).toEqual({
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
