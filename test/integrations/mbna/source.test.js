import source from '../../../src/integrations/mbna/source/accountSource';
import { useSource } from '../../helpers/accountSource';

const row = (referenceNumber, transactionDate) => ({
  referenceNumber,
  transactionDate,
  description: 'SHOP',
  amount: 5,
});

describe('MBNA as a source', () => {
  const { fetchTransactions } = useSource(source);
  const createApi = (list) => ({
    getBalance: vi.fn(async () => ({ currentBalance: 10, creditLimit: 900, raw: 'snapshot' })),
    getTransactions: vi.fn(async () => list),
  });

  it('turns the lists around, oldest first, and leaves those of the API as they are', async () => {
    const settled = [row('NEW', '2024-01-20'), row('MID', '2024-01-15'), row('OLD', '2024-01-10')];
    const pending = [row('TEMP', '2024-01-22'), row('TEMP', '2024-01-21')];
    const statements = [{ closingDate: '2024-01-12', statementBalance: 7, transactions: [], raw: {} }];
    const api = createApi({ currentCycle: { settled, pending }, statements, complete: true });
    const onProgress = vi.fn();
    const rows = await fetchTransactions(api, 'acc-1', '2024-01-01', { onProgress });
    expect(rows.settled.map(({ referenceNumber }) => referenceNumber)).toEqual(['OLD', 'MID', 'NEW']);
    expect(rows.pending.map(({ transactionDate }) => transactionDate)).toEqual(['2024-01-21', '2024-01-22']);
    expect(settled[0].referenceNumber).toBe('NEW');
    expect(rows.metadata).toEqual({
      statements: [{ closingDate: '2024-01-12', statementBalance: 7, transactions: [] }],
      currentCycle: { settled, pending },
    });
    expect(rows.sourceDataComplete).toBe(true);

    const [accountId, from, snapshot, options] = api.getTransactions.mock.calls[0];
    expect([accountId, from, snapshot]).toEqual(['acc-1', '2024-01-01', 'snapshot']);
    options.onProgress(1, 3);
    expect(onProgress).toHaveBeenLastCalledWith('Loading statement 1/3...');
    expect(api.getBalance).toHaveBeenCalledTimes(1);
  });

  it('says when the list is not complete, so that nothing in it counts as cancelled', async () => {
    const api = createApi({ currentCycle: { settled: [row('A')], pending: [] }, statements: [], complete: false });
    const rows = await fetchTransactions(api, 'acc-1', '2024-01-01', { onProgress: vi.fn() });
    expect(rows.sourceDataComplete).toBe(false);
  });

  it('has the balance and the limit when the statements could not be loaded', async () => {
    const api = createApi();
    api.getTransactions.mockRejectedValue(new Error('statement down'));
    const reader = source.open(api, { accountId: 'acc-1', displayName: 'Card', known: {} });
    const data = await reader.load('2024-01-01', { onProgress: vi.fn() });
    expect([data.balance(), data.creditLimit()]).toEqual([10, 900]);
    expect(() => data.rows('2024-01-01')).toThrow('statement down');
  });

  it('asks for the snapshot once when it can not be loaded, and has nothing then', async () => {
    const api = createApi();
    api.getBalance.mockRejectedValueOnce(new Error('snapshot down'));
    const reader = source.open(api, { accountId: 'acc-1', displayName: 'Card', known: {} });
    const data = await reader.load('2024-01-01', { onProgress: vi.fn() });
    expect(() => data.balance()).toThrow('snapshot down');
    expect(() => data.rows('2024-01-01')).toThrow('snapshot down');
    expect(api.getBalance).toHaveBeenCalledTimes(1);
    expect(api.getTransactions).not.toHaveBeenCalled();
  });

  describe('suggestStartDate', () => {
    it('should return date 30 days before oldest closing date', async () => {
      const mockApi = {
        getClosingDates: vi.fn(() => Promise.resolve(['2024-03-15', '2024-02-15', '2024-01-15'])),
      };

      const result = await source.suggestStartDate(mockApi, 'acc-1');

      expect(result).not.toBeNull();
      expect(result.date).toBe('2023-12-16');
      expect(result.description).toBe('30 days before oldest statement');
    });

    it('should return null when no closing dates available', async () => {
      const mockApi = {
        getClosingDates: vi.fn(() => Promise.resolve([])),
      };

      const result = await source.suggestStartDate(mockApi, 'acc-1');

      expect(result).toBeNull();
    });

    it('should return null when API call fails', async () => {
      const mockApi = {
        getClosingDates: vi.fn(() => Promise.reject(new Error('API error'))),
      };

      const result = await source.suggestStartDate(mockApi, 'acc-1');

      expect(result).toBeNull();
    });
  });
});
