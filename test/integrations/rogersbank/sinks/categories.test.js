/**
 * Tests for Rogers Bank → Monarch category resolution
 */

import { resolveRogersCategories } from '../../../../src/integrations/rogersbank/sinks/monarch/categories';

vi.mock('../../../../src/core/utils', () => ({
  debugLog: vi.fn(),
}));

vi.mock('../../../../src/api/monarch', () => ({
  default: { getCategoriesAndGroups: vi.fn() },
}));

vi.mock('../../../../src/services/common/accountService', () => ({
  default: { getAccountData: vi.fn() },
}));

vi.mock('../../../../src/mappers/category', () => ({
  applyCategoryMapping: vi.fn(),
  saveUserCategorySelection: vi.fn(),
  calculateAllCategorySimilarities: vi.fn(() => ({ bankCategory: 'x', categoryGroups: [] })),
}));

vi.mock('../../../../src/ui/components/categorySelector', () => ({
  showMonarchCategorySelector: vi.fn(),
}));

vi.mock('../../../../src/ui/toast', () => ({
  default: { show: vi.fn() },
}));

import monarchApi from '../../../../src/api/monarch';
import accountService from '../../../../src/services/common/accountService';
import {
  applyCategoryMapping,
  saveUserCategorySelection,
  calculateAllCategorySimilarities,
} from '../../../../src/mappers/category';
import { showMonarchCategorySelector } from '../../../../src/ui/components/categorySelector';

const MONARCH_CATEGORIES = [
  { id: 'c1', name: 'Restaurants' },
  { id: 'c2', name: 'Groceries' },
];
const NEEDS_SELECTION = { needsManualSelection: true };

const tx = (bankCategory, extra = {}) => ({
  bankCategory,
  autoCategory: null,
  merchant: `Shop ${bankCategory}`,
  originalStatement: `SHOP ${bankCategory}`,
  amount: -10,
  date: '2026-01-15',
  ...extra,
});

/** Answer the category selector with each of the given selections, in order */
function answerSelector(...selections) {
  selections.forEach((selection) => {
    showMonarchCategorySelector.mockImplementationOnce((_category, resolve) => resolve(selection));
  });
}

describe('resolveRogersCategories', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    accountService.getAccountData.mockReturnValue({});
    monarchApi.getCategoriesAndGroups.mockResolvedValue({ categories: MONARCH_CATEGORIES });
    applyCategoryMapping.mockImplementation((category) =>
      category === 'Restaurants' ? 'Restaurants & Bars' : NEEDS_SELECTION,
    );
  });

  test('returns nothing for no transactions', async () => {
    await expect(resolveRogersCategories([], 'acc-1')).resolves.toEqual([]);
    await expect(resolveRogersCategories(null, 'acc-1')).resolves.toEqual([]);
  });

  test('leaves everything Uncategorized when the account skips categorization', async () => {
    accountService.getAccountData.mockReturnValue({ skipCategorization: true });

    const result = await resolveRogersCategories(
      [tx('Restaurants'), tx('Other', { autoCategory: 'Financial Fees' })],
      'acc-1',
    );

    expect(result.map((t) => t.resolvedMonarchCategory)).toEqual(['Uncategorized', 'Uncategorized']);
    expect(monarchApi.getCategoriesAndGroups).not.toHaveBeenCalled();
  });

  test('uses automatic categories and saved mappings without asking', async () => {
    const result = await resolveRogersCategories(
      [tx('Fees', { autoCategory: 'Financial Fees' }), tx('Restaurants')],
      'acc-1',
    );

    expect(result.map((t) => t.resolvedMonarchCategory)).toEqual(['Financial Fees', 'Restaurants & Bars']);
    expect(showMonarchCategorySelector).not.toHaveBeenCalled();
    expect(applyCategoryMapping).toHaveBeenCalledWith('Restaurants', MONARCH_CATEGORIES);
  });

  test('asks once per unmapped bank category and saves a rule', async () => {
    answerSelector({ name: 'Groceries', assignmentType: 'rule' });

    const result = await resolveRogersCategories(
      [tx('Grocery Stores'), tx('Grocery Stores', { amount: -20 })],
      'acc-1',
    );

    expect(showMonarchCategorySelector).toHaveBeenCalledTimes(1);
    expect(showMonarchCategorySelector).toHaveBeenCalledWith(
      'Grocery Stores',
      expect.any(Function),
      { bankCategory: 'x', categoryGroups: [] },
      { merchant: 'SHOP Grocery Stores', amount: -10, date: '2026-01-15' },
    );
    expect(calculateAllCategorySimilarities).toHaveBeenCalledWith('Grocery Stores', MONARCH_CATEGORIES);
    expect(saveUserCategorySelection).toHaveBeenCalledWith('Grocery Stores', 'Groceries');
    expect(result.map((t) => t.resolvedMonarchCategory)).toEqual(['Groceries', 'Groceries']);
  });

  test('applies a one-time choice to this sync without saving it', async () => {
    answerSelector({ name: 'Groceries', assignmentType: 'once' });

    const [resolved] = await resolveRogersCategories([tx('Grocery Stores')], 'acc-1');

    expect(resolved.resolvedMonarchCategory).toBe('Groceries');
    expect(saveUserCategorySelection).not.toHaveBeenCalled();
  });

  test('leaves a skipped category Uncategorized and asks about the next one', async () => {
    answerSelector({ skipped: true }, { name: 'Groceries', assignmentType: 'once' });

    const result = await resolveRogersCategories([tx('Travel'), tx('Grocery Stores')], 'acc-1');

    expect(showMonarchCategorySelector).toHaveBeenCalledTimes(2);
    expect(result.map((t) => t.resolvedMonarchCategory)).toEqual(['Uncategorized', 'Groceries']);
  });

  test('stops asking after "skip all"', async () => {
    answerSelector({ skipAll: true });

    const result = await resolveRogersCategories([tx('Travel'), tx('Grocery Stores')], 'acc-1');

    expect(showMonarchCategorySelector).toHaveBeenCalledTimes(1);
    expect(result.map((t) => t.resolvedMonarchCategory)).toEqual(['Uncategorized', 'Uncategorized']);
  });

  test('cancels the sync when the user closes the selector', async () => {
    answerSelector(null);

    await expect(resolveRogersCategories([tx('Travel')], 'acc-1')).rejects.toThrow(
      'Category selection cancelled for "Travel"',
    );
  });

  test('falls back to Monarch-less matching when categories cannot be loaded', async () => {
    monarchApi.getCategoriesAndGroups.mockRejectedValue(new Error('offline'));
    answerSelector({ skipped: true });

    const [resolved] = await resolveRogersCategories([tx('Travel')], 'acc-1');

    expect(applyCategoryMapping).toHaveBeenCalledWith('Travel', []);
    expect(resolved.resolvedMonarchCategory).toBe('Uncategorized');
  });

  test('uses an empty list when Monarch returns no categories', async () => {
    monarchApi.getCategoriesAndGroups.mockResolvedValue({});

    await resolveRogersCategories([tx('Restaurants')], 'acc-1');

    expect(applyCategoryMapping).toHaveBeenCalledWith('Restaurants', []);
  });

  test('uses the merchant name when the transaction has no statement name', async () => {
    answerSelector({ skipped: true });

    await resolveRogersCategories([tx('Travel', { originalStatement: '' })], 'acc-1');
    answerSelector({ skipped: true });
    await resolveRogersCategories([tx('Travel', { originalStatement: '', merchant: '' })], 'acc-1');

    expect(showMonarchCategorySelector.mock.calls.map((call) => call[3].merchant)).toEqual(['Shop Travel', 'Unknown']);
  });
});
