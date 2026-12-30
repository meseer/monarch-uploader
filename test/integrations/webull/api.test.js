import { describe, it, expect, vi, afterEach } from 'vitest';
import { withReadCache } from '../../../src/core/readCache';
import {
  createApi,
  getWebullSigner,
  parseWebullJson,
  WEBULL_API_BASE,
} from '../../../src/integrations/webull/source/api';

function makeAuth(
  creds = {
    accessToken: 'mock-access-token',
    deviceId: 'mock-device-id',
    tradeToken: 'mock-trade-token',
  },
) {
  return {
    checkStatus: () => ({ authenticated: Boolean(creds) }),
    getCredentials: () => creds,
  };
}

function makeSigner() {
  return {
    _rq: vi.fn(() => 'mock-req-id'),
    encryptRequest: vi.fn(({ headers }) => ({
      ...headers,
      'x-s': 'mock-sig',
      'x-sv': 'xodp2vg9',
    })),
  };
}

function makeHttp(handler) {
  return {
    request: vi.fn(handler),
  };
}

describe('webull api', () => {
  afterEach(() => {
    delete window.WebullCaptcha;
    delete globalThis.unsafeWindow;
  });

  it('preserves 18-digit integer IDs as strings in parseWebullJson', () => {
    const raw = '{"accountList":[{"secAccountId":123456789012345678,"userId":987654321098765432,"small":42}]}';
    const parsed = parseWebullJson(raw);
    expect(parsed.accountList[0].secAccountId).toBe('123456789012345678');
    expect(parsed.accountList[0].userId).toBe('987654321098765432');
    expect(parsed.accountList[0].small).toBe(42);
  });

  it('resolves WebullCaptcha signer from window or unsafeWindow', () => {
    expect(getWebullSigner()).toBeNull();
    const signer = makeSigner();
    globalThis.unsafeWindow = { WebullCaptcha: signer };
    expect(getWebullSigner()).toBe(signer);

    const winSigner = makeSigner();
    window.WebullCaptcha = winSigner;
    expect(getWebullSigner()).toBe(winSigner);
  });

  it('fetches accounts, balance, and cached positions with signed headers', async () => {
    const signer = makeSigner();
    const http = makeHttp(async ({ url }) => {
      if (url.includes('/global/tradetab/display')) {
        return {
          status: 200,
          responseText:
            '{"accountList":[{"secAccountId":123456789012345678,"accountNumber":"1000001234","customerType":"CASH","accountType":"CASH","status":"audit_success"}]}',
          responseHeaders: '',
          response: null,
        };
      }
      if (url.includes('/assets/summary?secAccountId=123456789012345678')) {
        return {
          status: 200,
          responseText: JSON.stringify({
            capital: {
              currency: 'CAD',
              netLiquidationValue: '12500.50',
              totalMarketValue: '11000.00',
              totalCash: '1500.50',
              currencyCapital: [
                { currency: 'CAD', totalCash: '500.50' },
                { currency: 'USD', totalCash: '700.00' },
              ],
            },
            positions: [{ id: 'pos-1', quantity: '10', currency: 'USD' }],
          }),
          responseHeaders: '',
          response: null,
        };
      }
      return { status: 404, responseText: 'Not found', responseHeaders: '', response: null };
    });

    const api = createApi(http, makeAuth(), signer);
    await expect(api.checkConnection()).resolves.toBeUndefined();

    const accounts = await api.getAccountsSummary();
    expect(accounts).toHaveLength(1);
    expect(accounts[0].secAccountId).toBe('123456789012345678');

    const balance = await api.getBalance('1000001234');
    expect(balance).toEqual({
      currentBalance: 12500.5,
      currency: 'CAD',
      totalMarketValue: 11000,
      totalCash: 1500.5,
      currencyCapital: [
        { currency: 'CAD', totalCash: '500.50' },
        { currency: 'USD', totalCash: '700.00' },
      ],
    });

    // Positions should reuse the cached assets/summary without another HTTP call.
    const callCountBefore = http.request.mock.calls.length;
    const positions = await api.getPositions('1000001234');
    expect(http.request.mock.calls.length).toBe(callCountBefore);
    expect(positions.positions).toHaveLength(1);
    expect(positions.currencyCapital).toHaveLength(2);
    expect(positions.isWhole).toBe(true);
    expect(signer.encryptRequest).toHaveBeenCalled();
  });

  it('paginates order/list via lastId and stops when page is partial or older than cutoff', async () => {
    const signer = makeSigner();
    const page1 = Array.from({ length: 50 }, (_, idx) => ({
      id: `ord-${idx + 1}`,
      items: [{ id: `ord-${idx + 1}`, status: 'Filled', filledTime0: Date.UTC(2026, 5, 20) }],
    }));
    const page2 = [{ id: 'ord-51', items: [{ id: 'ord-51', status: 'Filled', filledTime0: Date.UTC(2026, 4, 1) }] }];

    const http = makeHttp(async ({ url, data }) => {
      if (url.includes('/global/tradetab/display')) {
        return {
          status: 200,
          responseText:
            '{"accountList":[{"secAccountId":123456789012345678,"accountNumber":"1000001234","customerType":"CASH","status":"audit_success"}]}',
          responseHeaders: '',
          response: null,
        };
      }
      if (url === `${WEBULL_API_BASE}/order/list?secAccountId=123456789012345678`) {
        const body = JSON.parse(data);
        return {
          status: 200,
          responseText: JSON.stringify(body.lastId ? page2 : page1),
          responseHeaders: '',
          response: null,
        };
      }
      return { status: 404, responseText: '', responseHeaders: '', response: null };
    });

    const api = createApi(http, makeAuth(), signer);
    const orders = await api.getOrders('1000001234', '2026-06-01');
    expect(orders).toHaveLength(51);

    // Early stop when oldest order in a full page is already before fromDate - 7 days
    const oldPage = Array.from({ length: 50 }, (_, idx) => ({
      id: `old-${idx + 1}`,
      items: [{ id: `old-${idx + 1}`, status: 'Filled', filledTime0: Date.UTC(2025, 0, 1) }],
    }));
    const http2 = makeHttp(async ({ url }) => {
      if (url.includes('/global/tradetab/display')) {
        return {
          status: 200,
          responseText:
            '{"accountList":[{"secAccountId":123456789012345678,"accountNumber":"1000001234","customerType":"CASH","status":"audit_success"}]}',
          responseHeaders: '',
          response: null,
        };
      }
      return { status: 200, responseText: JSON.stringify(oldPage), responseHeaders: '', response: null };
    });
    const api2 = createApi(http2, makeAuth(), signer);
    const orders2 = await api2.getOrders('1000001234', '2026-06-01');
    expect(orders2).toHaveLength(50);
  });

  it('handles missing credentials, missing signer, and HTTP errors cleanly', async () => {
    const http = makeHttp(async () => ({ status: 200, responseText: '{}', responseHeaders: '', response: null }));
    await expect(createApi(http, makeAuth(null), makeSigner()).getAccountsSummary()).rejects.toThrow(/Not signed in/i);
    await expect(createApi(http, makeAuth()).getAccountsSummary()).rejects.toThrow(/signer is unavailable/i);

    const errHttp = (status, responseText) =>
      makeHttp(async () => ({
        status,
        responseText,
        responseHeaders: '',
        response: null,
      }));

    await expect(createApi(errHttp(401, ''), makeAuth(), makeSigner()).getAccountsSummary()).rejects.toThrow(
      /Not signed in/i,
    );
    await expect(
      createApi(errHttp(403, '{"code":"trade.token.expire"}'), makeAuth(), makeSigner()).getAccountsSummary(),
    ).rejects.toThrow(/trading session expired/i);
    await expect(
      createApi(errHttp(403, 'Illegal Client'), makeAuth(), makeSigner()).getAccountsSummary(),
    ).rejects.toThrow(/HTTP 403/i);
    await expect(createApi(errHttp(500, 'err'), makeAuth(), makeSigner()).getAccountsSummary()).rejects.toThrow(
      /HTTP 500/i,
    );
    await expect(createApi(errHttp(200, 'not-json'), makeAuth(), makeSigner()).getAccountsSummary()).rejects.toThrow(
      /invalid JSON/i,
    );

    // checkConnection throws when no open accounts are returned
    const emptyApi = createApi(errHttp(200, '{"accountList":[]}'), makeAuth(), makeSigner());
    await expect(emptyApi.checkConnection()).rejects.toThrow(/Not signed in/i);

    // unknown accountId throws
    await expect(emptyApi.getBalance('9999999999')).rejects.toThrow(/was not found/i);
  });

  it('throws when assets/summary is missing netLiquidationValue', async () => {
    const http = makeHttp(async ({ url }) => {
      if (url.includes('/global/tradetab/display')) {
        return {
          status: 200,
          responseText:
            '{"accountList":[{"secAccountId":123456789012345678,"accountNumber":"1000001234","customerType":"CASH","status":"audit_success"}]}',
          responseHeaders: '',
          response: null,
        };
      }
      return { status: 200, responseText: '{"capital":{}}', responseHeaders: '', response: null };
    });
    const api = createApi(http, makeAuth(), makeSigner());
    await expect(api.getBalance('1000001234')).rejects.toThrow(/missing netLiquidationValue/i);
  });

  it('fetches positions uncached, handles numeric capital fields, empty orders, and no tradeToken', async () => {
    const signer = makeSigner();
    const http = makeHttp(async ({ url }) => {
      if (url.includes('/global/tradetab/display')) {
        return {
          status: 200,
          responseText:
            '{"accountList":[{"secAccountId":123456789012345678,"accountNumber":"1000001234","customerType":"CASH","status":"audit_success"}]}',
          responseHeaders: '',
          response: null,
        };
      }
      if (url.includes('/assets/summary')) {
        return {
          status: 200,
          responseText: JSON.stringify({
            capital: { netLiquidationValue: 5000 },
          }),
          responseHeaders: '',
          response: null,
        };
      }
      return { status: 200, responseText: '[]', responseHeaders: '', response: null };
    });

    const api = createApi(http, makeAuth({ accessToken: 'at', deviceId: 'did', tradeToken: null }), signer);
    const pos = await api.getPositions('1000001234');
    expect(pos).toEqual({ positions: [], currencyCapital: [], isWhole: false });

    const bal = await api.getBalance('1000001234');
    expect(bal).toEqual({
      currentBalance: 5000,
      currency: 'CAD',
      totalMarketValue: 0,
      totalCash: 0,
      currencyCapital: [],
    });

    const orders = await api.getOrders('1000001234');
    expect(orders).toEqual([]);
  });

  it('falls back to readWebullCredentials when createApi receives a storage adapter instead of auth', async () => {
    document.cookie = 'web_lt=mock-cookie-token; path=/';
    document.cookie = 'web_did=mock-cookie-did; path=/';
    const signer = makeSigner();
    const http = makeHttp(async () => ({
      status: 200,
      responseText:
        '{"accountList":[{"secAccountId":123456789012345678,"accountNumber":"1000001234","customerType":"CASH","status":"audit_success"}]}',
      responseHeaders: '',
      response: null,
    }));
    // Runtime src/index.ts passes StorageAdapter (no getCredentials) as the 2nd arg to createApi.
    const api = createApi(http, {}, signer);
    const accounts = await api.getAccountsSummary();
    expect(accounts).toHaveLength(1);
    document.cookie = 'web_lt=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    document.cookie = 'web_did=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  });

  it('fetches funding transfers (INCOMING + OUTGOING) and statement dates', async () => {
    const signer = makeSigner();
    const http = makeHttp(async ({ url, data }) => {
      if (url.includes('/global/tradetab/display')) {
        return {
          status: 200,
          responseText:
            '{"accountList":[{"secAccountId":123456789012345678,"accountNumber":"1000001234","customerType":"CASH","status":"audit_success"}]}',
          responseHeaders: '',
          response: null,
        };
      }
      if (url.includes('/funding/transfer/list')) {
        const body = JSON.parse(data);
        if (body.direction === 'INCOMING') {
          if (!body.lastTransferId) {
            const page1 = Array.from({ length: 50 }, (_, i) => ({
              transferId: `tr-${i + 1}`,
              amount: '10',
              status: 'COMPLETED',
            }));
            return { status: 200, responseText: JSON.stringify(page1), responseHeaders: '', response: null };
          }
          return {
            status: 200,
            responseText: JSON.stringify([{ transferId: 'tr-51', amount: '20', status: 'COMPLETED' }]),
            responseHeaders: '',
            response: null,
          };
        }
        return { status: 200, responseText: '[]', responseHeaders: '', response: null };
      }
      if (url.includes('/statement/web/getStatementDate')) {
        return {
          status: 200,
          responseText: JSON.stringify(['2026-01', '2025-12', '']),
          responseHeaders: '',
          response: null,
        };
      }
      return { status: 404, responseText: '', responseHeaders: '', response: null };
    });

    const api = createApi(http, makeAuth(), signer);
    const transfers = await api.getFundingTransfers('1000001234');
    expect(transfers).toHaveLength(51);
    expect(transfers[50]).toEqual({ transferId: 'tr-51', amount: '20', status: 'COMPLETED', direction: 'INCOMING' });

    const dates = await api.getStatementDates('1000001234');
    expect(dates).toEqual(['2026-01', '2025-12']);
  });

  it('lists statements with pagination and downloads binary PDFs via queryStatementFile + POST download', async () => {
    const signer = makeSigner();
    const pdfBytes = new TextEncoder().encode('%PDF-1.4\n%%EOF').buffer;
    const http = makeHttp(async ({ url, method, data, responseType }) => {
      if (url.includes('/global/tradetab/display')) {
        return {
          status: 200,
          responseText:
            '{"accountList":[{"secAccountId":123456789012345678,"accountNumber":"1000001234","customerType":"CASH","status":"audit_success"}]}',
          responseHeaders: '',
          response: null,
        };
      }
      if (url.includes('/statement/listStatement')) {
        const body = JSON.parse(data);
        if (body.pageNo === 1) {
          const items = Array.from({ length: 20 }, (_, i) => ({
            id: `stmt-${i + 1}`,
            date: '2026-05',
            showName: `2026-05(${i + 1})`,
          }));
          return {
            status: 200,
            responseText: JSON.stringify({ data: items, pagination: { pageNo: 1, pageSize: 20, totalPage: 2 } }),
            responseHeaders: '',
            response: null,
          };
        }
        return {
          status: 200,
          responseText: JSON.stringify({
            data: [{ id: 'stmt-21', date: '2026-04', showName: '2026-04(1)' }],
            pagination: { pageNo: 2, pageSize: 20, totalPage: 2 },
          }),
          responseHeaders: '',
          response: null,
        };
      }
      if (url.includes('/statement/queryStatementFile')) {
        if (url.includes('recordId=missing-path')) {
          return {
            status: 200,
            responseText: JSON.stringify({ id: 'missing-path' }),
            responseHeaders: '',
            response: null,
          };
        }
        return {
          status: 200,
          responseText: JSON.stringify({ id: 'stmt-1', path: '/files/s1.pdf' }),
          responseHeaders: '',
          response: null,
        };
      }
      if (url.includes('/statement/download')) {
        expect(method).toBe('POST');
        expect(responseType).toBe('arraybuffer');
        return { status: 200, responseText: '', responseHeaders: '', response: pdfBytes };
      }
      return { status: 404, responseText: '', responseHeaders: '', response: null };
    });

    const api = createApi(http, makeAuth(), signer);
    const list = await api.listStatements('1000001234');
    expect(list).toHaveLength(21);
    expect(list[20].id).toBe('stmt-21');

    const downloaded = await api.downloadStatementPdf('1000001234', 'stmt-1');
    expect(downloaded).toBe(pdfBytes);

    await expect(api.downloadStatementPdf('1000001234', 'missing-path')).rejects.toThrow(/missing a download path/i);

    // HTTP error branches on statement/download
    const makeDownloadErrApi = (downloadResp) =>
      createApi(
        makeHttp(async ({ url }) => {
          if (url.includes('/global/tradetab/display')) {
            return {
              status: 200,
              responseText:
                '{"accountList":[{"secAccountId":123456789012345678,"accountNumber":"1000001234","customerType":"CASH","status":"audit_success"}]}',
              responseHeaders: '',
              response: null,
            };
          }
          if (url.includes('/statement/queryStatementFile')) {
            return { status: 200, responseText: '{"path":"/f.pdf"}', responseHeaders: '', response: null };
          }
          return downloadResp;
        }),
        makeAuth(),
        signer,
      );

    await expect(
      makeDownloadErrApi({ status: 401, responseText: '', responseHeaders: '', response: null }).downloadStatementPdf(
        '1000001234',
        's1',
      ),
    ).rejects.toThrow(/Not signed in/i);
    await expect(
      makeDownloadErrApi({
        status: 403,
        responseText: '{"code":"trade.token.expire"}',
        responseHeaders: '',
        response: null,
      }).downloadStatementPdf('1000001234', 's1'),
    ).rejects.toThrow(/trading session expired/i);
    await expect(
      makeDownloadErrApi({
        status: 403,
        responseText: 'denied',
        responseHeaders: '',
        response: null,
      }).downloadStatementPdf('1000001234', 's1'),
    ).rejects.toThrow(/HTTP 403/i);
    await expect(
      makeDownloadErrApi({
        status: 500,
        responseText: 'err',
        responseHeaders: '',
        response: null,
      }).downloadStatementPdf('1000001234', 's1'),
    ).rejects.toThrow(/HTTP 500/i);
    await expect(
      makeDownloadErrApi({
        status: 200,
        responseText: '',
        responseHeaders: '',
        response: 'not-buffer',
      }).downloadStatementPdf('1000001234', 's1'),
    ).rejects.toThrow(/binary PDF data/i);

    // Signer disappearing between queryStatementFile and statement/download throws signer error
    let callNum = 0;
    const vanishSignerHttp = makeHttp(async ({ url }) => {
      if (url.includes('/global/tradetab/display')) {
        return {
          status: 200,
          responseText:
            '{"accountList":[{"secAccountId":123456789012345678,"accountNumber":"1000001234","customerType":"CASH","status":"audit_success"}]}',
          responseHeaders: '',
          response: null,
        };
      }
      callNum += 1;
      if (callNum === 1) {
        delete window.WebullCaptcha;
        return { status: 200, responseText: '{"path":"/f.pdf"}', responseHeaders: '', response: null };
      }
      return { status: 200, responseText: '', responseHeaders: '', response: pdfBytes };
    });
    window.WebullCaptcha = makeSigner();
    await expect(createApi(vanishSignerHttp, makeAuth()).downloadStatementPdf('1000001234', 's1')).rejects.toThrow(
      /signer is unavailable/i,
    );
  });

  it('reuses accounts, assets summary, transfers, statements, PDFs and order pages within a sync', async () => {
    const pdfBytes = new Uint8Array([37, 80, 68, 70]).buffer;
    const signer = makeSigner();
    const orderPage = (id, ms, count = 50) =>
      Array.from({ length: count }, (_, i) => ({
        id: `${id}-${i}`,
        items: [{ id: `${id}-item-${i}`, filledTime0: ms }],
      }));
    const http = makeHttp(async ({ url, data }) => {
      if (url.includes('/global/tradetab/display')) {
        return {
          status: 200,
          responseText:
            '{"accountList":[{"secAccountId":123456789012345678,"accountNumber":"1000001234","customerType":"CASH","status":"audit_success"}]}',
          responseHeaders: '',
          response: null,
        };
      }
      if (url.includes('/assets/summary')) {
        return {
          status: 200,
          responseText:
            '{"capital":{"netLiquidationValue":"100","totalMarketValue":"50","totalCash":"50","currencyCapital":[{"currency":"CAD","totalCash":"50"}]},"positions":[]}',
          responseHeaders: '',
          response: null,
        };
      }
      if (url.includes('/funding/transfer/list')) {
        return { status: 200, responseText: '[{"transferId":"t1"}]', responseHeaders: '', response: null };
      }
      if (url.includes('/order/list')) {
        const body = JSON.parse(data);
        const groups = body.lastId
          ? orderPage('p2', Date.parse('2026-01-10T00:00:00Z'), 1)
          : orderPage('p1', Date.parse('2026-03-01T00:00:00Z'), 50);
        return { status: 200, responseText: JSON.stringify(groups), responseHeaders: '', response: null };
      }
      if (url.includes('/statement/listStatement')) {
        return {
          status: 200,
          responseText: '{"data":[{"id":"s1","date":"2026-02"}],"pagination":{"totalPage":1}}',
          responseHeaders: '',
          response: null,
        };
      }
      if (url.includes('/statement/queryStatementFile')) {
        return { status: 200, responseText: '{"path":"/f.pdf"}', responseHeaders: '', response: null };
      }
      return { status: 200, responseText: '', responseHeaders: '', response: pdfBytes };
    });

    const api = createApi(http, makeAuth(), signer);
    await withReadCache(async () => {
      await api.getAccountsSummary();
      await api.getAccountsSummary();
      await api.getBalance('1000001234');
      await api.getBalance('1000001234');
      await api.getPositions('1000001234');
      await api.getFundingTransfers('1000001234');
      await api.getFundingTransfers('1000001234');
      expect(await api.getOrders('1000001234', '2026-03-15')).toHaveLength(50);
      expect(await api.getOrders('1000001234', '2026-01-01')).toHaveLength(51);
      await api.listStatements('1000001234');
      await api.listStatements('1000001234');
      await api.downloadStatementPdf('1000001234', 's1');
      await api.downloadStatementPdf('1000001234', 's1');
    });

    const urls = http.request.mock.calls.map(([req]) => req.url);
    expect(urls.filter((u) => u.includes('/global/tradetab/display'))).toHaveLength(1);
    expect(urls.filter((u) => u.includes('/assets/summary'))).toHaveLength(1);
    expect(urls.filter((u) => u.includes('/funding/transfer/list'))).toHaveLength(2);
    expect(urls.filter((u) => u.includes('/order/list'))).toHaveLength(2);
    expect(urls.filter((u) => u.includes('/statement/listStatement'))).toHaveLength(1);
    expect(urls.filter((u) => u.includes('/statement/download'))).toHaveLength(1);
  });
});
