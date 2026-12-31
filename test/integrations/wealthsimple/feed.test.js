import wealthsimpleApi from '../../../src/integrations/wealthsimple/source/api';
import { openFeed } from '../../../src/integrations/wealthsimple/source/feed';

vi.mock('../../../src/integrations/wealthsimple/source/api', () => ({
  default: { fetchTransactionPage: vi.fn() },
}));

const item = (id, occurredAt) => ({ canonicalId: id, occurredAt });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('openFeed', () => {
  it('reuses already-fetched page items when a later call asks for an earlier date on the same page', async () => {
    wealthsimpleApi.fetchTransactionPage.mockResolvedValueOnce({
      items: [item('new', '2026-03-20T12:00:00Z'), item('old', '2026-02-10T12:00:00Z')],
      nextCursor: 'cursor-1',
    });

    const feed = openFeed('acc-1');
    const recent = await feed('2026-03-01');
    const wider = await feed('2026-02-15');
    expect(recent.map((x) => x.canonicalId)).toEqual(['new']);
    expect(wider.map((x) => x.canonicalId)).toEqual(['new']);

    expect(wealthsimpleApi.fetchTransactionPage).toHaveBeenCalledTimes(1);
  });

  it('continues from the saved cursor when a later call needs older pages', async () => {
    wealthsimpleApi.fetchTransactionPage
      .mockResolvedValueOnce({
        items: [item('p1-a', '2026-03-20T12:00:00Z'), item('p1-b', '2026-03-05T12:00:00Z')],
        nextCursor: 'cursor-1',
      })
      .mockResolvedValueOnce({
        items: [item('p2-a', '2026-02-20T12:00:00Z'), item('p2-b', '2026-01-15T12:00:00Z')],
        nextCursor: null,
      });

    const feed = openFeed('acc-1');
    const recent = await feed('2026-03-10');
    const older = await feed('2026-02-01');
    expect(recent.map((x) => x.canonicalId)).toEqual(['p1-a']);
    expect(older.map((x) => x.canonicalId)).toEqual(['p1-a', 'p1-b', 'p2-a']);

    expect(wealthsimpleApi.fetchTransactionPage).toHaveBeenCalledTimes(2);
    expect(wealthsimpleApi.fetchTransactionPage.mock.calls[0][2]).toBeNull();
    expect(wealthsimpleApi.fetchTransactionPage.mock.calls[1][2]).toBe('cursor-1');
  });

  it('stops on an empty page and keeps undated items for downstream skip reporting', async () => {
    wealthsimpleApi.fetchTransactionPage
      .mockResolvedValueOnce({
        items: [item('no-date', null)],
        nextCursor: 'cursor-1',
      })
      .mockResolvedValueOnce({
        items: [],
        nextCursor: null,
      });

    const rows = await openFeed('acc-1')('2026-03-01');
    expect(rows.map((x) => x.canonicalId)).toEqual(['no-date']);
    expect(wealthsimpleApi.fetchTransactionPage).toHaveBeenCalledTimes(2);
  });

  it('goes on from the page that failed, and never asks for one twice at a time', async () => {
    wealthsimpleApi.fetchTransactionPage
      .mockResolvedValueOnce({ items: [item('a', '2026-03-20T12:00:00Z')], nextCursor: 'cursor-1' })
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ items: [item('b', '2026-03-10T12:00:00Z')], nextCursor: null });
    const feed = openFeed('acc-1');
    await expect(feed('2026-03-01')).rejects.toThrow('down');
    const both = await Promise.all([feed('2026-03-01'), feed('2026-03-15')]);
    expect(both.map((rows) => rows.map((x) => x.canonicalId))).toEqual([['a', 'b'], ['a']]);
    expect(wealthsimpleApi.fetchTransactionPage).toHaveBeenCalledTimes(3);
  });
});
