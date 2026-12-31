import { withReadCache } from '../../../src/core/readCache';
import monarchApi from '../../../src/api/monarch';
import wealthsimpleApi from '../../../src/integrations/wealthsimple/source/api';
import { holdingsHooks } from '../../../src/integrations/wealthsimple/sinks/monarch/holdings';
import accountService from '../../../src/services/common/accountService';
import { showMonarchSecuritySelector } from '../../../src/ui/components/securitySelector';
import { fetchPositions } from '../../../src/integrations/wealthsimple/source/holdings';

vi.mock('../../../src/api/monarch', () => ({ default: { searchSecurities: vi.fn() } }));
vi.mock('../../../src/integrations/wealthsimple/source/api', () => ({
  default: {
    fetchAccountsWithBalance: vi.fn(),
    fetchAccountCurrentFinancialPositions: vi.fn(),
    fetchIdentityPositions: vi.fn(),
  },
}));
vi.mock('../../../src/services/common/accountService', () => ({
  default: { getHoldingMapping: vi.fn(), saveHoldingMapping: vi.fn() },
}));
vi.mock('../../../src/ui/components/securitySelector', () => ({ showMonarchSecuritySelector: vi.fn() }));

const stock = {
  quantity: '5',
  averagePrice: { amount: '20' },
  security: { id: 'sec-a', securityType: 'EQUITY', stock: { symbol: 'AAA', name: 'Example Corp' } },
};
const coin = { quantity: '0.5', security: { id: 'sec-b', securityType: 'CRYPTOCURRENCY', stock: { symbol: 'BTC' } } };
const option = {
  quantity: '-1',
  security: {
    id: 'sec-o',
    securityType: 'OPTION',
    stock: { symbol: 'AAA' },
    optionDetails: { osiSymbol: 'AAA   260619C00050000' },
  },
};
const listedCash = { quantity: '9', security: { id: 'other', securityType: 'CURRENCY', stock: { symbol: 'CAD' } } };
const usd = { security: { id: 'sec-c-usd', securityType: 'CURRENCY' }, cashBalance: -5 };

beforeEach(() => {
  vi.resetAllMocks();
  wealthsimpleApi.fetchAccountsWithBalance.mockResolvedValue({ a: { cad: 100, usd: null } });
  wealthsimpleApi.fetchIdentityPositions.mockResolvedValue([stock]);
});

describe('holdingsHooks', () => {
  it('identifies positions, and cash by its currency', () => {
    expect(
      [stock, option, listedCash, usd].map((p) => [holdingsHooks.getPositionKey(p), holdingsHooks.getDisplaySymbol(p)]),
    ).toEqual([
      ['sec-a', 'AAA'],
      ['sec-o', 'AAA260619C00050000'],
      ['cash-cad', 'CUR:CAD'],
      ['cash-usd', 'CUR:USD'],
    ]);
    expect(holdingsHooks.getTickerForAutoRepair(usd)).toBeNull();
  });

  it('uploads short positions as positive, and cash as it is', () => {
    expect(holdingsHooks.buildHoldingUpdate(option)).toEqual({ quantity: 1, costBasis: 0, securityType: 'option' });
    expect(holdingsHooks.buildHoldingUpdate(coin).securityType).toBe('equity');
    expect(holdingsHooks.buildHoldingUpdate({ quantity: 2 })).toEqual({ quantity: 2, costBasis: 0 });
    expect(holdingsHooks.buildHoldingUpdate(usd)).toEqual({ quantity: -5, costBasis: 1, securityType: 'cash' });
    expect(holdingsHooks.getQuantity(option)).toBe(1);
    expect(holdingsHooks.getQuantity(usd)).toBe(0);
  });
});

describe('resolveSecurityMapping', () => {
  const resolve = (position) => holdingsHooks.resolveSecurityMapping('a', position);

  it('knows cash and mapped positions', async () => {
    accountService.getHoldingMapping.mockReturnValue({ securityId: 'm-1' });
    expect(await resolve(usd)).toBe('77359007714940929');
    expect(await resolve(stock)).toBe('m-1');
    expect(showMonarchSecuritySelector).not.toHaveBeenCalled();
  });

  it('finds coins by themselves, and only an exact match', async () => {
    monarchApi.searchSecurities.mockResolvedValue([
      { id: 'm-x', ticker: 'BTC-USDT' },
      { id: 'm-btc', ticker: 'BTC-USD' },
    ]);
    expect(await resolve(coin)).toBe('m-btc');
    expect(accountService.saveHoldingMapping).toHaveBeenCalledWith('wealthsimple', 'a', 'sec-b', {
      securityId: 'm-btc',
      symbol: 'BTC',
    });
  });

  it.each([
    ['finds nothing', () => Promise.resolve([])],
    ['fails', () => Promise.reject(new Error('down'))],
  ])('asks when the search %s', async (_name, search) => {
    monarchApi.searchSecurities.mockImplementation(search);
    showMonarchSecuritySelector.mockImplementation((_position, done) => done({ id: 'm-picked' }));
    expect(await resolve(coin)).toBe('m-picked');
  });

  it('is null when the user cancels', async () => {
    showMonarchSecuritySelector.mockImplementation((_position, done) => done(null));
    expect(await resolve(stock)).toBeNull();
    expect(showMonarchSecuritySelector.mock.calls[0][0]).toMatchObject({
      security: { symbol: 'AAA', name: 'Example Corp' },
      openQuantity: 5,
    });
  });

  it('fails without a security', async () => {
    await expect(resolve({ quantity: 1 })).rejects.toThrow('Position has no security ID');
  });
});

describe('fetchPositions', () => {
  const cad = { security: { id: 'sec-c-cad', securityType: 'CURRENCY' }, cashBalance: 100 };

  it('adds the cash, once per currency', async () => {
    wealthsimpleApi.fetchAccountCurrentFinancialPositions.mockResolvedValue([stock, listedCash]);
    expect(await fetchPositions('a', 'MANAGED_TFSA')).toEqual([stock, cad]);
    expect(await fetchPositions('a', 'SELF_DIRECTED_TFSA')).toEqual([stock, cad]);
    expect(wealthsimpleApi.fetchAccountCurrentFinancialPositions).toHaveBeenCalledTimes(1);
  });

  it('does not take an empty list as proof that everything was sold', async () => {
    wealthsimpleApi.fetchIdentityPositions.mockResolvedValue([]);
    expect(await fetchPositions('a', 'SELF_DIRECTED_TFSA')).toEqual({ positions: [cad] });
  });

  it('returns what it could load', async () => {
    wealthsimpleApi.fetchIdentityPositions.mockRejectedValueOnce(new Error('down'));
    expect(await fetchPositions('a', 'SELF_DIRECTED_TFSA')).toEqual({ positions: [cad], error: 'Positions: down' });
    wealthsimpleApi.fetchAccountsWithBalance.mockRejectedValueOnce(new Error('slow'));
    expect(await fetchPositions('a', 'SELF_DIRECTED_TFSA')).toEqual({ positions: [stock], error: 'Cash: slow' });
  });

  it('reuses complete positions within a sync, and retries after a partial failure', async () => {
    wealthsimpleApi.fetchIdentityPositions.mockRejectedValueOnce(new Error('down')).mockResolvedValue([stock]);
    await withReadCache(async () => {
      expect(await fetchPositions('a', 'SELF_DIRECTED_TFSA')).toEqual({ positions: [cad], error: 'Positions: down' });
      expect(await fetchPositions('a', 'SELF_DIRECTED_TFSA')).toEqual([stock, cad]);
      expect(await fetchPositions('a', 'SELF_DIRECTED_TFSA')).toEqual([stock, cad]);
    });
    expect(wealthsimpleApi.fetchIdentityPositions).toHaveBeenCalledTimes(2);
    expect(wealthsimpleApi.fetchAccountsWithBalance).toHaveBeenCalledTimes(2);
  });
});
