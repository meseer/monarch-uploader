import {
  cashPosition,
  fetchTdPositions,
  holdingsHooks,
  resolveTdSecurity,
} from '../../../src/integrations/tdwebbroker/sinks/monarch/holdings';
import accountService from '../../../src/services/common/accountService';
import { MONARCH_CASH_SECURITY_IDS } from '../../../src/services/common/holdingsSync';
import { showMonarchSecuritySelector } from '../../../src/ui/components/securitySelector';
import { CAD_NO } from './helpers';
import { normalizePosition } from '../../../src/integrations/tdwebbroker/source/positions';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn() }));
vi.mock('../../../src/services/common/accountService', () => ({ default: { getHoldingMapping: vi.fn() } }));
vi.mock('../../../src/ui/components/securitySelector', () => ({ showMonarchSecuritySelector: vi.fn() }));
vi.mock('../../../src/api/monarch', () => ({ default: {} }));

beforeEach(() => vi.clearAllMocks());

describe('normalizePosition', () => {
  it('reads a flat record', () => {
    expect(
      normalizePosition(
        {
          symbol: 'aaa',
          securityNumber: 'S1',
          quantity: 10,
          averageCost: 12.5,
          description: 'Alpha Corp',
          market: 'CA',
        },
        'CAD',
      ),
    ).toEqual({
      kind: 'security',
      key: 'S1',
      symbol: 'AAA',
      quantity: 10,
      averageCost: 12.5,
      currency: 'CAD',
      security: { symbol: 'AAA', description: 'Alpha Corp', listingMarket: 'CA' },
    });
  });

  it('reads a nested security and derives average cost from book value', () => {
    const position = normalizePosition(
      {
        security: { displayTicker: 'bbb', cusip: 'C1', name: 'Beta', market: 'US' },
        position: { quantity: '4' },
        bookValue: { amount: 100 },
      },
      'USD',
    );
    expect(position).toMatchObject({
      key: 'C1',
      symbol: 'BBB',
      quantity: 4,
      averageCost: 25,
      security: { description: 'Beta', listingMarket: 'US' },
    });
  });

  it('uses the symbol as key and leaves unknown cost empty', () => {
    expect(normalizePosition({ symbol: 'C', openQuantity: 0, totalBookValue: 5 }, 'CAD')).toMatchObject({
      key: 'C',
      averageCost: null,
    });
    expect(normalizePosition({ symbol: 'D', quantity: 2 }, 'CAD').averageCost).toBeNull();
  });

  it('reads TD live position payload with object symbol, quote desc, securityId and averageCostPerUnit', () => {
    const position = normalizePosition(
      {
        name: 'GLB X US DOLL CURR-A ETF',
        symbol: { tickerSymbol: 'DLR', formattedSymbol: 'DLR', market: 'CA' },
        quote: { desc: 'GLOBAL X U.S. DOLLAR CURRENCY ETF' },
        averageCostPerUnit: 14.6305,
        quantity: 21302,
        bookValue: 311658.27,
        securityId: '28749F',
        cusip: '379948102',
      },
      'CAD',
    );
    expect(position).toEqual({
      kind: 'security',
      key: '28749F',
      symbol: 'DLR',
      quantity: 21302,
      averageCost: 14.6305,
      currency: 'CAD',
      security: { symbol: 'DLR', description: 'GLOBAL X U.S. DOLLAR CURRENCY ETF', listingMarket: 'CA' },
    });
  });

  it('reads alternative nested security fields and logs when symbol is missing', () => {
    const position = normalizePosition(
      {
        securityInfo: { ticker: 'xeqt', description: 'iShares Core Equity', exchange: 'TSX' },
        securityNumber: 'S9',
        quantity: 5,
      },
      'CAD',
    );
    expect(position).toMatchObject({
      key: 'S9',
      symbol: 'XEQT',
      security: { symbol: 'XEQT', description: 'iShares Core Equity', listingMarket: 'TSX' },
    });

    const symbolless = normalizePosition({ securityNumber: 'S10', quantity: 2 }, 'CAD');
    expect(symbolless).toMatchObject({ key: 'S10', symbol: '', quantity: 2 });
  });

  it('returns null without a key or a quantity', () => {
    expect(normalizePosition({ quantity: 1 }, 'CAD')).toBeNull();
    expect(normalizePosition({ symbol: 'A', quantity: 'many' }, 'CAD')).toBeNull();
    expect(normalizePosition({ symbol: 'A', quantity: ' ' }, 'CAD')).toBeNull();
  });
});

describe('fetchTdPositions', () => {
  it('adds cash as a currency holding and skips unreadable records', async () => {
    const api = {
      getPositions: vi.fn(async () => ({
        currency: 'USD',
        cashBalance: 50,
        records: [{ symbol: 'A', quantity: 1 }, { foo: 1 }],
      })),
    };
    const positions = await fetchTdPositions(api, CAD_NO);
    expect(positions.map((p) => [p.kind, p.key, p.quantity])).toEqual([
      ['security', 'A', 1],
      ['cash', 'cash-usd', 50],
    ]);
  });

  it('falls back to the balance snapshot for cash', async () => {
    const api = {
      getPositions: vi.fn(async () => ({ currency: 'CAD', cashBalance: null, records: [] })),
      getBalanceSnapshot: vi.fn(async () => ({ cashBalance: 12 })),
    };
    expect(await fetchTdPositions(api, CAD_NO)).toEqual([cashPosition('CAD', 12)]);
  });

  it('adds no cash holding for a currency Monarch has no security for', async () => {
    const api = { getPositions: vi.fn(async () => ({ currency: 'EUR', cashBalance: 1, records: [] })) };
    expect(await fetchTdPositions(api, CAD_NO)).toEqual([]);
  });
});

describe('resolveTdSecurity', () => {
  it('maps cash to Monarch currency securities', async () => {
    expect(await resolveTdSecurity(CAD_NO, cashPosition('CAD', 1))).toBe(MONARCH_CASH_SECURITY_IDS.CAD);
    expect(await resolveTdSecurity(CAD_NO, cashPosition('USD', 1))).toBe(MONARCH_CASH_SECURITY_IDS.USD);
    expect(await resolveTdSecurity(CAD_NO, { ...cashPosition('EUR', 1) })).toBeNull();
  });

  it('uses a stored mapping, else asks the user', async () => {
    const position = normalizePosition({ symbol: 'A', quantity: 1 }, 'CAD');
    accountService.getHoldingMapping.mockReturnValueOnce({ securityId: 'sec-1' });
    expect(await resolveTdSecurity(CAD_NO, position)).toBe('sec-1');
    expect(accountService.getHoldingMapping).toHaveBeenCalledWith('tdwebbroker', CAD_NO, 'A');

    showMonarchSecuritySelector.mockImplementationOnce((p, done) => done({ id: 'sec-2' }));
    expect(await resolveTdSecurity(CAD_NO, position)).toBe('sec-2');
    expect(showMonarchSecuritySelector).toHaveBeenCalledWith(position, expect.any(Function), {
      sourceLabel: 'TD Direct Investing',
    });

    showMonarchSecuritySelector.mockImplementationOnce((p, done) => done(null));
    expect(await resolveTdSecurity(CAD_NO, position)).toBeNull();
  });
});

describe('holdingsHooks', () => {
  const position = normalizePosition({ symbol: 'A', quantity: -3, averageCost: 2 }, 'CAD');

  it('extracts keys, symbols, quantities and the update payload', () => {
    expect(holdingsHooks.getPositionKey(position)).toBe('A');
    expect(holdingsHooks.getPositionKey({ key: '' })).toBeUndefined();
    expect(holdingsHooks.getDisplaySymbol(position)).toBe('A');
    expect(holdingsHooks.getDisplaySymbol({})).toBeNull();
    expect(holdingsHooks.getTickerForAutoRepair(position)).toBe('A');
    expect(holdingsHooks.getTickerForAutoRepair({})).toBeNull();
    expect(holdingsHooks.getQuantity(position)).toBe(3);
    expect(holdingsHooks.getQuantity({})).toBe(0);
    expect(holdingsHooks.buildHoldingUpdate(position)).toEqual({ quantity: -3, costBasis: 2 });
    expect(holdingsHooks.buildHoldingUpdate({ ...position, averageCost: null })).toEqual({ quantity: -3 });
    expect(holdingsHooks.buildHoldingUpdate(cashPosition('CAD', 5))).toEqual({
      quantity: 5,
      costBasis: 1,
      securityType: 'cash',
    });
  });

  it('resolves securities through resolveTdSecurity', async () => {
    expect(await holdingsHooks.resolveSecurityMapping(CAD_NO, cashPosition('CAD', 1))).toBe(
      MONARCH_CASH_SECURITY_IDS.CAD,
    );
  });
});
