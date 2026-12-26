/** Loading the details of new Wealthsimple transactions, each with its own request */

import { fetchAndProcessCashTransactions } from '../../../src/integrations/wealthsimple/sinks/monarch/transactions';
import { fetchAndProcessInvestmentTransactions } from '../../../src/integrations/wealthsimple/sinks/monarch/transactionsInvestment';
import wealthsimpleApi from '../../../src/integrations/wealthsimple/source/api';

vi.mock('../../../src/integrations/wealthsimple/source/api');
vi.mock('../../../src/api/monarch');
vi.mock('../../../src/ui/toast', () => ({ default: { show: vi.fn() } }));
vi.mock('../../../src/ui/components/categorySelector', () => ({
  showMonarchCategorySelector: vi.fn(),
  showManualTransactionCategorization: vi.fn(),
}));

const row = (id, type, extra = {}) => ({
  externalCanonicalId: id,
  canonicalId: id,
  accountId: 'account',
  type,
  occurredAt: '2026-01-15T18:00:00.000000+00:00',
  status: 'completed',
  unifiedStatus: 'COMPLETED',
  amount: 100,
  amountSign: 'negative',
  assetSymbol: 'AAA',
  ...extra,
});
const account = (type) => ({
  skipCategorization: true,
  wealthsimpleAccount: { id: 'account', nickname: 'Example', type },
});

const INVESTMENT_ROWS = [
  row('funding_intent-transfer', 'INTERNAL_TRANSFER', { subType: 'SOURCE' }),
  row('order-managed', 'MANAGED_BUY'),
  row('diy', 'DIY_BUY'),
  row('order-crypto', 'CRYPTO_BUY'),
  row('split', 'CORPORATE_ACTION', { subType: 'SUBDIVISION' }),
];
const CASH_ROWS = [
  row('funding_intent-bill-1', 'WITHDRAWAL', { subType: 'BILL_PAY', billPayCompanyName: 'Example Hydro' }),
  row('funding_intent-bill-2', 'WITHDRAWAL', { subType: 'BILL_PAY', billPayCompanyName: 'Example Water' }),
  row('funding_intent-etransfer', 'WITHDRAWAL', { subType: 'E_TRANSFER', eTransferName: 'Example Person' }),
];
const DETAIL_REQUESTS = [
  'fetchFundingIntentStatusSummary',
  'fetchInternalTransfer',
  'fetchFundsTransfer',
  'fetchActivityByOrdersServiceOrderId',
  'fetchExtendedOrder',
  'fetchCryptoOrder',
  'fetchCorporateActionChildActivities',
  'fetchShortOptionPositionExpiryDetail',
];

const onProgress = vi.fn();
const amounts = (transactions) => Object.fromEntries(transactions.map(({ id, amount }) => [id, amount]));
const run = (process, type, rows) =>
  process(account(type), '2026-01-01', '2026-01-31', { rawTransactions: rows, onProgress });

beforeEach(() => {
  vi.clearAllMocks();
  DETAIL_REQUESTS.forEach((name) => wealthsimpleApi[name].mockResolvedValue(null));
  wealthsimpleApi.fetchFundingIntents.mockResolvedValue(new Map());
  wealthsimpleApi.fetchSpendTransactions.mockResolvedValue(new Map());
});

it('keeps every investment transaction when its details are missing', async () => {
  const result = await run(fetchAndProcessInvestmentTransactions, 'SELF_DIRECTED_TFSA', INVESTMENT_ROWS);
  expect(Object.keys(amounts(result)).sort()).toEqual(INVESTMENT_ROWS.map((tx) => tx.externalCanonicalId).sort());
  expect(wealthsimpleApi.fetchActivityByOrdersServiceOrderId).toHaveBeenCalledWith('account', 'order-managed');
  expect(wealthsimpleApi.fetchExtendedOrder).toHaveBeenCalledWith('diy');
  expect(wealthsimpleApi.fetchCryptoOrder).toHaveBeenCalledWith('order-crypto');
  expect(onProgress.mock.calls.flat().filter((message) => message.startsWith('Order'))).toEqual([
    'Order details (1/3)',
    'Order details (2/3)',
    'Order details (3/3)',
  ]);
});

it('keeps every cash transaction when its details are missing', async () => {
  const result = await run(fetchAndProcessCashTransactions, 'CASH', CASH_ROWS);
  expect(amounts(result)).toEqual({
    'funding_intent-bill-1': -100,
    'funding_intent-bill-2': -100,
    'funding_intent-etransfer': -100,
  });
});

it('gives each bill payment its own note, whichever answer comes first', async () => {
  const answers = {};
  wealthsimpleApi.fetchFundingIntentStatusSummary.mockImplementation(
    (id) =>
      new Promise((resolve) => {
        answers[id] = () => resolve({ annotation: `note of ${id}` });
        if (answers['funding_intent-bill-2']) {
          answers['funding_intent-bill-2']();
          answers['funding_intent-bill-1']();
        }
      }),
  );
  const result = await run(fetchAndProcessCashTransactions, 'CASH', CASH_ROWS.slice(0, 2));
  for (const { id, notes } of result) expect(notes).toContain(`note of ${id}`);
  expect(result).toHaveLength(2);
});
