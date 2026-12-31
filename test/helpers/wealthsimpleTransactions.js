/**
 * Wealthsimple's transactions for Monarch, with the details that the source
 * loads for them. Tests mock Wealthsimple's API, and put the rows in `feed`.
 */

import * as reconciliation from '../../src/integrations/wealthsimple/sinks/monarch/transactionsReconciliation';
import * as transactions from '../../src/integrations/wealthsimple/sinks/monarch/transactions';
import { loadDetails } from '../../src/integrations/wealthsimple/source/details';

/** The rows of the account, unless a test gives them itself */
export const feed = vi.fn(async () => []);

const withSource =
  (process) =>
  async (account, from, to, options = {}) =>
    process(account, from, to, {
      rawTransactions: options.rawTransactions ?? (await feed()),
      readDetails: (request) => loadDetails(account.wealthsimpleAccount, request),
      ...options,
    });

export const processTransactions = withSource(transactions.processTransactions);
export const processCashTransactions = withSource(transactions.processCashTransactions);
export const processCreditCardTransactions = withSource(transactions.processCreditCardTransactions);
export const processInvestmentTransactions = withSource(transactions.processInvestmentTransactions);
export const processLineOfCreditTransactions = withSource(transactions.processLineOfCreditTransactions);

const detailsOf = (type) => (request) => loadDetails({ id: 'acct-123', type }, request);

export const reconcileWealthsimpleFetchedPending = async (tag, pending, rows, type = 'CREDIT_CARD', options = {}) =>
  reconciliation.reconcileWealthsimpleFetchedPending(tag, pending, rows, type, {
    readDetails: detailsOf(type),
    ...options,
  });
export const reconcilePendingTransactions = async (id, rows, days, type = 'CREDIT_CARD', options = {}) =>
  reconciliation.reconcilePendingTransactions(id, rows, days, type, { readDetails: detailsOf(type), ...options });
export async function regenerateSettledNotes(row) {
  const details = await detailsOf('CREDIT_CARD')({ rows: [row], haveSettled: true });
  return reconciliation.regenerateSettledNotes(row, details);
}

export {
  formatReconciliationMessage,
  formatTransactionIdForNotes,
  getSettlementDate,
} from '../../src/integrations/wealthsimple/sinks/monarch/transactionsReconciliation';
