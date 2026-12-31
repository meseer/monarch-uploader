import { readHeld } from '../../src/services/common/accountReads';

/**
 * What a source gives each sink, one at a time: `read` and `describeAccount`
 * for Fistful, and `fetchTransactions` for Monarch.
 */
export function useSource(source, hooks = {}) {
  const open = (api, accountId, displayName = 'Account', known = {}) =>
    source.open(api, { accountId, displayName, known });
  return {
    describeAccount: async (...account) => open(...account).describe(),
    async read(api, accountId, month) {
      const from = `${month}-01`;
      return (await open(api, accountId).load(from, { onProgress: () => {} })).toFacts(from);
    },
    fetchTransactions: async (api, accountId, from, callbacks) => {
      const load = (...range) => open(api, accountId).load(...range);
      return readHeld(load, hooks, accountId).rows(from, callbacks);
    },
  };
}
