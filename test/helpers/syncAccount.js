/**
 * The orchestrator with an institution made of plain functions, as the tests
 * of a sync give them: `fetchTransactions`, `fetchBalanceHistory`,
 * `fetchPositions` and `suggestStartDate` beside the hooks, and `getBalance`
 * and `getCreditLimit` in the API.
 */

import { hold } from '../../src/integrations/accountSource';
import { prepareAccountForSync as prepare, syncAccount as sync } from '../../src/services/common/syncOrchestrator';
import { showProgressDialog } from '../../src/ui/components/progressDialog';

const loadFrom =
  ({ fetchTransactions, fetchBalanceHistory, fetchPositions }, api, accountId) =>
  async (from, callbacks) => {
    const [rows, balance, creditLimit] = await Promise.all([
      hold(async () => fetchTransactions(api, accountId, from, callbacks)),
      hold(async () => (await api.getBalance(accountId)).currentBalance),
      hold(async () => api.getCreditLimit(accountId)),
    ]);
    return {
      rows,
      balance,
      creditLimit,
      ...(fetchBalanceHistory && {
        balanceHistory: (...since) => fetchBalanceHistory(api, accountId, ...since),
      }),
      ...(fetchPositions && { positions: async () => fetchPositions(api, accountId) }),
    };
  };

export const syncAccount = async ({ api, ...params }) =>
  sync({ ...params, load: loadFrom(params.hooks, api, params.account.accountId) });

export const prepareAccountForSync = async (params) =>
  prepare({ ...params, source: { suggestStartDate: params.hooks.suggestStartDate } });

/** One account from its mapping to its upload, without the others that a sync has */
export async function prepareAndSyncAccount(params) {
  const result = await prepareAccountForSync(params);
  if (result.skipped) return { success: true, message: 'Skipped', skipped: true };
  if (result.cancelled) return { success: false, message: result.message };
  return syncAccount({ ...params, ...result.prepared, progressDialog: showProgressDialog([], '') });
}
