import { resolveQuestradeCategories } from '../../../src/integrations/questrade/sinks/monarch/orderCategories';
import monarchApi from '../../../src/api/monarch';
import accountService from '../../../src/services/common/accountService';
import { applyCategoryMapping, saveUserCategorySelection } from '../../../src/mappers/category';
import { showMonarchCategorySelector } from '../../../src/ui/components/categorySelector';

vi.mock('../../../src/core/utils', () => ({ debugLog: vi.fn() }));
vi.mock('../../../src/api/monarch', () => ({ default: { getCategoriesAndGroups: vi.fn() } }));
vi.mock('../../../src/services/common/accountService', () => ({ default: { getAccountData: vi.fn() } }));
vi.mock('../../../src/mappers/category', () => ({
  applyCategoryMapping: vi.fn(),
  saveUserCategorySelection: vi.fn(),
  calculateAllCategorySimilarities: vi.fn(() => ({})),
}));
vi.mock('../../../src/ui/components/categorySelector', () => ({ showMonarchCategorySelector: vi.fn() }));

const orderTx = (orderAction) => ({
  orderAction,
  autoCategory: null,
  merchant: 'Example',
  amount: -10,
  date: '2026-03-05',
});
const activityTx = { orderAction: null, autoCategory: 'Dividends & Capital Gains' };
const answer = (...selections) =>
  selections.forEach((selection) => {
    showMonarchCategorySelector.mockImplementationOnce((_action, resolve) => resolve(selection));
  });
const resolve = async (...transactions) =>
  (await resolveQuestradeCategories(transactions, 'a')).map((tx) => tx.resolvedMonarchCategory);

describe('resolveQuestradeCategories', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    showMonarchCategorySelector.mockReset();
    accountService.getAccountData.mockReturnValue({});
    monarchApi.getCategoriesAndGroups.mockResolvedValue({ categories: [] });
    applyCategoryMapping.mockImplementation((action) => (action === 'Buy' ? 'Buy' : { needsManualSelection: true }));
  });

  it('never asks about activity, or loads categories for it', async () => {
    expect(await resolve(activityTx)).toEqual(['Dividends & Capital Gains']);
    expect(monarchApi.getCategoriesAndGroups).not.toHaveBeenCalled();
  });

  it('asks once per unknown action and saves the rule', async () => {
    answer({ id: 'c', name: 'Investments' });
    expect(await resolve(orderTx('Buy'), orderTx('Sell'), orderTx('sell'))).toEqual([
      'Buy',
      'Investments',
      'Investments',
    ]);
    expect(showMonarchCategorySelector).toHaveBeenCalledTimes(1);
    expect(showMonarchCategorySelector.mock.calls[0][3]).toEqual({
      merchant: 'Example',
      amount: 10,
      date: '2026-03-05',
    });
    expect(saveUserCategorySelection).toHaveBeenCalledWith('Sell', 'Investments');
  });

  it('stops asking after "skip all", keeping known mappings', async () => {
    answer({ skipAll: true });
    expect(await resolve(orderTx('Sell'), orderTx('Short'), orderTx('Buy'))).toEqual([
      'Uncategorized',
      'Uncategorized',
      'Buy',
    ]);
    expect(showMonarchCategorySelector).toHaveBeenCalledTimes(1);
  });

  it('asks even when Monarch categories cannot be loaded, and stops when cancelled', async () => {
    monarchApi.getCategoriesAndGroups.mockRejectedValue(new Error('down'));
    answer(null);
    await expect(resolve(orderTx('Sell'))).rejects.toThrow('Category selection cancelled for "Sell"');
  });

  it('leaves orders Uncategorized when the account skips categorization', async () => {
    accountService.getAccountData.mockReturnValue({ skipCategorization: true });
    expect(await resolve(orderTx('Buy'), activityTx)).toEqual(['Uncategorized', 'Dividends & Capital Gains']);
    expect(showMonarchCategorySelector).not.toHaveBeenCalled();
  });
});
