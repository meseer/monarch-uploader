import monarchApi from '../../../src/api/monarch';
import { readMonarchHoldings } from '../../../src/services/migration/monarchHoldings';

vi.mock('../../../src/api/monarch', () => ({ default: { getHoldings: vi.fn() } }));

const account = { id: 'm1', type: 'investment', currency: 'CAD', isOnlyInMonarch: true };
const list = (...nodes) =>
  monarchApi.getHoldings.mockResolvedValue({ aggregateHoldings: { edges: nodes.map((node) => ({ node })) } });
const node = (over = {}) => ({
  quantity: 2,
  totalValue: 41.5,
  security: { id: 's1', name: 'Foo Fund', type: 'etf', ticker: 'FOO' },
  holdings: [],
  ...over,
});

describe('holdings that only Monarch has', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-03-15T12:00:00'), toFake: ['Date'] });
    monarchApi.getHoldings.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('lists securities in the currency of the account, and cash in its own', async () => {
    list(
      node(),
      node({ security: { id: 'c', name: 'US Dollar', type: 'cash', ticker: 'CUR:USD' }, quantity: 7 }),
      node({ security: null, holdings: [{ name: 'Cash', type: 'cash', ticker: '' }], quantity: 5 }),
      node({ security: null, holdings: [{ name: 'Private Co', type: 'other' }], totalValue: null }),
    );
    expect(await readMonarchHoldings(account)).toEqual({
      what: 'holdings',
      date: '2026-03-15',
      positions: [
        {
          security: { type: 'etf', id: 's1', symbol: 'FOO', name: 'Foo Fund', currency: 'CAD' },
          quantity: '2',
          value: { amount: '41.5', currency: 'CAD' },
        },
        {
          security: { type: 'cash', symbol: 'USD', currency: 'USD' },
          quantity: '7',
          value: { amount: '7', currency: 'USD' },
        },
        {
          security: { type: 'cash', symbol: 'CAD', currency: 'CAD' },
          quantity: '5',
          value: { amount: '5', currency: 'CAD' },
        },
        { security: { type: 'other', name: 'Private Co', currency: 'CAD' }, quantity: '2' },
      ],
    });
    expect(monarchApi.getHoldings).toHaveBeenCalledWith(['m1']);
  });

  it('has nothing to say about an account that only has a balance there', async () => {
    list();
    expect(await readMonarchHoldings(account)).toBeUndefined();
    monarchApi.getHoldings.mockRejectedValue(new Error('down'));
    expect(await readMonarchHoldings(account)).toBeUndefined();
  });

  it('leaves alone what the institution tells by itself, and accounts without securities', async () => {
    expect(await readMonarchHoldings({ ...account, isOnlyInMonarch: false })).toBeUndefined();
    expect(await readMonarchHoldings({ ...account, type: 'chequing' })).toBeUndefined();
    expect(monarchApi.getHoldings).not.toHaveBeenCalled();
  });
});
