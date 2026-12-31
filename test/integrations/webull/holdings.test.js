import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../src/services/common/accountService', () => ({
  default: {
    getHoldingMapping: vi.fn(),
  },
}));

vi.mock('../../../src/ui/components/securitySelector', () => ({
  showMonarchSecuritySelector: vi.fn(),
}));

import accountService from '../../../src/services/common/accountService';
import { MONARCH_CASH_SECURITY_IDS } from '../../../src/services/common/holdingsSync';
import { showMonarchSecuritySelector } from '../../../src/ui/components/securitySelector';
import {
  cashPosition,
  fetchWebullPositions,
  holdingsHooks,
  resolveWebullSecurity,
} from '../../../src/integrations/webull/sinks/monarch/holdings';
import { normalizePosition } from '../../../src/integrations/webull/source/positions';

describe('webull holdings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('normalizes raw positions and skips records missing key or quantity', () => {
    const pos = normalizePosition({
      id: 'pos-1',
      currency: 'USD',
      quantity: '15',
      costPrice: '100.50',
      items: [
        {
          ticker: {
            tickerId: '999001',
            symbol: 'ACME',
            name: 'Acme Corp',
            disExchangeCode: 'NASDAQ',
            currencyCode: 'USD',
          },
        },
      ],
    });
    expect(pos).toEqual({
      kind: 'security',
      key: '999001',
      symbol: 'ACME',
      quantity: 15,
      averageCost: 100.5,
      currency: 'USD',
      security: { symbol: 'ACME', description: 'Acme Corp', listingMarket: 'NASDAQ' },
    });

    expect(normalizePosition({ quantity: '10' })).toBeNull();
    expect(normalizePosition({ symbol: 'ACME' })).toBeNull();

    // Direct ticker/numeric fields without items array or tickerId
    const direct = normalizePosition({
      symbol: 'BAR',
      quantity: 25,
      ticker: { tinyName: 'Bar Ltd', exchangeCode: 'NYSE', currencyCode: 'USD' },
    });
    expect(direct).toEqual({
      kind: 'security',
      key: 'BAR',
      symbol: 'BAR',
      quantity: 25,
      averageCost: null,
      currency: 'USD',
      security: { symbol: 'BAR', description: 'Bar Ltd', listingMarket: 'NYSE' },
    });
  });

  it('fetches positions plus CAD and non-zero USD cash', async () => {
    const api = {
      getPositions: vi.fn(async () => ({
        positions: [
          {
            currency: 'CAD',
            quantity: '50',
            costPrice: '12.00',
            items: [{ ticker: { tickerId: '888001', symbol: 'FOO', name: 'Foo Inc', disExchangeCode: 'TSX' } }],
          },
          { currency: 'CAD' }, // skipped
        ],
        currencyCapital: [
          { currency: 'CAD', totalCash: '500.25' },
          { currency: 'USD', totalCash: '120.00' },
          { currency: 'EUR', totalCash: '10.00' }, // unsupported cash currency ignored
        ],
      })),
    };

    const positions = await fetchWebullPositions(api, '1000001234');
    expect(positions).toHaveLength(3);
    expect(positions[0].key).toBe('888001');
    expect(positions[1]).toMatchObject({ kind: 'cash', key: 'cash-cad', quantity: 500.25 });
    expect(positions[2]).toMatchObject({ kind: 'cash', key: 'cash-usd', quantity: 120 });
  });

  it('adds zero CAD cash fallback when currencyCapital is empty', async () => {
    const api = {
      getPositions: vi.fn(async () => ({ positions: [], currencyCapital: [] })),
    };
    const positions = await fetchWebullPositions(api, '1000001234');
    expect(positions).toEqual([cashPosition('CAD', 0)]);
  });

  it('resolves cash, cached mappings, and interactive security selector', async () => {
    expect(await resolveWebullSecurity('1000001234', cashPosition('CAD', 10))).toBe(MONARCH_CASH_SECURITY_IDS.CAD);

    const secPos = {
      kind: 'security',
      key: '999001',
      symbol: 'ACME',
      quantity: 10,
      averageCost: 50,
      currency: 'USD',
      security: { symbol: 'ACME', description: 'Acme Corp', listingMarket: 'NASDAQ' },
    };

    accountService.getHoldingMapping.mockReturnValueOnce({ securityId: 'sec-cached' });
    expect(await resolveWebullSecurity('1000001234', secPos)).toBe('sec-cached');

    accountService.getHoldingMapping.mockReturnValueOnce(null);
    showMonarchSecuritySelector.mockImplementationOnce((_pos, cb) => cb({ id: 'sec-picked' }));
    expect(await resolveWebullSecurity('1000001234', secPos)).toBe('sec-picked');

    accountService.getHoldingMapping.mockReturnValueOnce(null);
    showMonarchSecuritySelector.mockImplementationOnce((_pos, cb) => cb(null));
    expect(await resolveWebullSecurity('1000001234', secPos)).toBeNull();
  });

  it('builds holding updates via holdingsHooks', async () => {
    const secPos = {
      kind: 'security',
      key: '999001',
      symbol: 'ACME',
      quantity: 10,
      averageCost: 50,
      currency: 'USD',
      security: { symbol: 'ACME', description: 'Acme Corp', listingMarket: 'NASDAQ' },
    };
    expect(holdingsHooks.getPositionKey(secPos)).toBe('999001');
    expect(holdingsHooks.getDisplaySymbol(secPos)).toBe('ACME');
    expect(holdingsHooks.getQuantity(secPos)).toBe(10);
    expect(holdingsHooks.buildHoldingUpdate(secPos)).toEqual({ quantity: 10, costBasis: 50 });
    expect(holdingsHooks.getTickerForAutoRepair(secPos)).toBe('ACME');

    const cash = cashPosition('USD', 25);
    expect(holdingsHooks.buildHoldingUpdate(cash)).toEqual({
      quantity: 25,
      costBasis: 1,
      securityType: 'cash',
    });
    expect(await holdingsHooks.resolveSecurityMapping('1000001234', cash)).toBe(MONARCH_CASH_SECURITY_IDS.USD);

    // Null averageCost and empty fields in hooks
    const noCost = {
      kind: 'security',
      key: '',
      symbol: '',
      quantity: 0,
      averageCost: null,
      currency: 'CAD',
      security: { symbol: '', description: '', listingMarket: '' },
    };
    expect(holdingsHooks.getPositionKey(noCost)).toBeUndefined();
    expect(holdingsHooks.getDisplaySymbol(noCost)).toBeNull();
    expect(holdingsHooks.getQuantity(noCost)).toBe(0);
    expect(holdingsHooks.buildHoldingUpdate(noCost)).toEqual({ quantity: 0 });
    expect(holdingsHooks.getTickerForAutoRepair(noCost)).toBeNull();
  });
});
