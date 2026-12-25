/**
 * Tests for Wealthsimple currency tags
 *
 * Investment and cash accounts can hold USD, so any transaction whose amount is
 * not in CAD must reach the CSV with its currency code as a tag, whichever path
 * processed it (rules engine, manual categorization, skipped categorization).
 */

import '../../helpers/registerWealthsimple';
import {
  fetchAndProcessCashTransactions,
  fetchAndProcessInvestmentTransactions,
} from '../../../src/integrations/wealthsimple/sinks/monarch/transactions';
import wealthsimpleApi from '../../../src/integrations/wealthsimple/source/api';
import { showManualTransactionCategorization } from '../../../src/ui/components/categorySelector';

vi.mock('../../../src/integrations/wealthsimple/source/api');
vi.mock('../../../src/api/monarch');
vi.mock('../../../src/mappers/category');
vi.mock('../../../src/ui/toast', () => {
  const mock = { show: vi.fn() };
  return { ...mock, default: mock };
});
vi.mock('../../../src/ui/components/categorySelector', () => ({
  showMonarchCategorySelector: vi.fn(),
  showManualTransactionCategorization: vi.fn(),
}));

const account = {
  wealthsimpleAccount: { id: 'account-1', nickname: 'Example Account' },
};

const buildTx = (overrides) => ({
  externalCanonicalId: 'tx-1',
  occurredAt: '2026-01-15T17:00:00.000000+00:00',
  unifiedStatus: 'COMPLETED',
  status: null,
  amount: 100,
  amountSign: 'positive',
  ...overrides,
});

const interest = { type: 'INTEREST', subType: null };
const unknown = { type: 'EXAMPLE_UNKNOWN', subType: 'EXAMPLE' };

const process = async (fetchAndProcess, tx, options = {}) => {
  wealthsimpleApi.fetchTransactions.mockResolvedValue([buildTx(tx)]);
  const result = await fetchAndProcess(account, '2026-01-01', '2026-01-31', options);
  expect(result).toHaveLength(1);
  return result[0];
};

beforeEach(() => {
  vi.clearAllMocks();
  wealthsimpleApi.fetchSpendTransactions = vi.fn().mockResolvedValue(new Map());
  showManualTransactionCategorization.mockImplementation((_tx, resolve) => {
    resolve({ merchant: 'Example Merchant', category: { name: 'Shopping' } });
  });
});

describe.each([
  ['investment', fetchAndProcessInvestmentTransactions],
  ['cash', fetchAndProcessCashTransactions],
])('Wealthsimple %s transactions', (_label, fetchAndProcess) => {
  it.each([
    ['matched by a rule', interest, {}],
    ['categorized manually', unknown, {}],
    ['with categorization skipped', unknown, { skipCategorization: true }],
  ])('tags USD transactions %s', async (_case, tx, options) => {
    const usd = await process(fetchAndProcess, { ...tx, currency: 'USD' }, options);
    const cad = await process(fetchAndProcess, { ...tx, currency: 'CAD' }, options);

    expect(usd.foreignCurrency).toBe('USD');
    expect(cad.foreignCurrency).toBeNull();
  });
});
