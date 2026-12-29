import { fetchIdentityPositions } from '../../../src/integrations/wealthsimple/source/positions';
import { makeGraphQLQuery } from '../../../src/integrations/wealthsimple/source/graphql';

vi.mock('../../../src/integrations/wealthsimple/source/graphql', () => ({ makeGraphQLQuery: vi.fn() }));
vi.mock('../../../src/integrations/wealthsimple/source/auth', async (original) => ({
  ...(await original()),
  checkAuth: () => ({ authenticated: true, identityId: 'me' }),
}));

const answer = (positions) => ({ identity: { financials: { current: { positions } } } });
const page = (ids, hasNextPage) =>
  answer({ edges: ids.map((id) => ({ node: { id } })), pageInfo: { hasNextPage, endCursor: ids.at(-1) } });

describe('the pages of Wealthsimple positions', () => {
  beforeEach(() => makeGraphQLQuery.mockReset());

  it('are put together', async () => {
    makeGraphQLQuery.mockResolvedValueOnce(page(['a', 'b'], true)).mockResolvedValueOnce(page(['c'], false));
    expect((await fetchIdentityPositions('x')).map(({ id }) => id)).toEqual(['a', 'b', 'c']);
  });

  it('can end with an empty one', async () => {
    makeGraphQLQuery.mockResolvedValueOnce(page(['a'], true)).mockResolvedValueOnce(page([], false));
    expect(await fetchIdentityPositions('x')).toHaveLength(1);
  });

  it.each([
    ['nothing', {}],
    ['no positions', { identity: { financials: { current: null } } }],
    ['no list', answer({ pageInfo: { hasNextPage: false } })],
    ['an empty page before the last one', page([], true)],
  ])('fail when a later one has %s', async (_name, later) => {
    makeGraphQLQuery.mockResolvedValueOnce(page(['a'], true)).mockResolvedValueOnce(later);
    await expect(fetchIdentityPositions('x')).rejects.toThrow('did not send all positions');
  });

  it('are none for an account without any', async () => {
    makeGraphQLQuery.mockResolvedValueOnce({});
    expect(await fetchIdentityPositions('x')).toEqual([]);
  });
});
