vi.mock('../../../src/core/utils', () => ({
  debugLog: vi.fn(),
  stringSimilarity: vi.fn(() => 0),
}));
vi.mock('../../../src/services/common/configStore', () => ({
  getCategoryMapping: vi.fn(),
  setCategoryMapping: vi.fn(),
}));
vi.mock('../../../src/mappers/category', () => ({
  calculateAllCategorySimilarities: vi.fn(() => ({})),
}));
vi.mock('../../../src/ui/components/categorySelector', () => ({
  showMonarchCategorySelector: vi.fn(),
}));
vi.mock('../../../src/api/monarch', () => ({
  default: { getCategoriesAndGroups: vi.fn() },
}));
vi.mock('../../../src/services/common/accountService', () => ({
  default: { getAccountData: vi.fn() },
}));

import { resolvePcFinancialCategories } from '../../../src/integrations/pcfinancial/sinks/monarch/categories';
import { getCategoryMapping, setCategoryMapping } from '../../../src/services/common/configStore';
import { showMonarchCategorySelector } from '../../../src/ui/components/categorySelector';
import { stringSimilarity } from '../../../src/core/utils';
import monarchApi from '../../../src/api/monarch';
import accountService from '../../../src/services/common/accountService';

const groceries = (extra = {}) => ({
  merchant: "Nofrills Dean's",
  originalStatement: "NOFRILLS DEAN'S #3410",
  amount: -73.32,
  date: '2026-11-29',
  bankCategoryCode: 'FOOD-GROCERIES',
  bankCategoryLabel: 'Food and Groceries',
  ...extra,
});

describe('resolvePcFinancialCategories', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    accountService.getAccountData.mockReturnValue(null);
    getCategoryMapping.mockReturnValue(null);
    stringSimilarity.mockReturnValue(0);
    monarchApi.getCategoriesAndGroups.mockResolvedValue({ categories: [{ id: '1', name: 'Groceries' }] });
  });

  it('returns an empty array for empty or missing input', async () => {
    await expect(resolvePcFinancialCategories([], 'a')).resolves.toEqual([]);
    await expect(resolvePcFinancialCategories(null, 'a')).resolves.toEqual([]);
  });

  it('uses the stored mapping keyed by group code, without prompting', async () => {
    getCategoryMapping.mockReturnValue('Groceries');
    const result = await resolvePcFinancialCategories([groceries(), groceries()], 'a');
    expect(getCategoryMapping).toHaveBeenCalledWith('pcfinancial', 'FOOD-GROCERIES');
    expect(result.map((t) => t.resolvedMonarchCategory)).toEqual(['Groceries', 'Groceries']);
    expect(showMonarchCategorySelector).not.toHaveBeenCalled();
  });

  it('auto-matches the label to a Monarch category and saves the mapping by code', async () => {
    stringSimilarity.mockReturnValue(0.99);
    const [tx] = await resolvePcFinancialCategories([groceries()], 'a');
    expect(tx.resolvedMonarchCategory).toBe('Groceries');
    expect(setCategoryMapping).toHaveBeenCalledWith('pcfinancial', 'FOOD-GROCERIES', 'Groceries');
  });

  it('prompts once per group, showing the label, and persists a rule by code', async () => {
    showMonarchCategorySelector.mockImplementation((_label, resolve) =>
      resolve({ name: 'Groceries', assignmentType: 'rule' }),
    );
    const result = await resolvePcFinancialCategories([groceries(), groceries({ amount: -5 })], 'a');
    expect(showMonarchCategorySelector).toHaveBeenCalledTimes(1);
    expect(showMonarchCategorySelector.mock.calls[0][0]).toBe('Food and Groceries');
    expect(setCategoryMapping).toHaveBeenCalledWith('pcfinancial', 'FOOD-GROCERIES', 'Groceries');
    expect(result.every((t) => t.resolvedMonarchCategory === 'Groceries')).toBe(true);
  });

  it('applies a one-time selection to the whole sync without persisting', async () => {
    showMonarchCategorySelector.mockImplementation((_l, resolve) =>
      resolve({ name: 'Groceries', assignmentType: 'once' }),
    );
    const result = await resolvePcFinancialCategories([groceries(), groceries()], 'a');
    expect(setCategoryMapping).not.toHaveBeenCalled();
    expect(result.map((t) => t.resolvedMonarchCategory)).toEqual(['Groceries', 'Groceries']);
  });

  it('marks everything remaining Uncategorized after "skip all"', async () => {
    showMonarchCategorySelector.mockImplementation((_l, resolve) => resolve({ skipAll: true }));
    const other = groceries({
      bankCategoryCode: 'HEALTHCARE-DRUG-STORES',
      bankCategoryLabel: 'Healthcare and Drug Stores',
    });
    const result = await resolvePcFinancialCategories([groceries(), other], 'a');
    expect(showMonarchCategorySelector).toHaveBeenCalledTimes(1);
    expect(result.map((t) => t.resolvedMonarchCategory)).toEqual(['Uncategorized', 'Uncategorized']);
  });

  it('leaves a single skipped group Uncategorized and keeps prompting for the next', async () => {
    showMonarchCategorySelector
      .mockImplementationOnce((_l, resolve) => resolve({ skipped: true }))
      .mockImplementationOnce((_l, resolve) => resolve({ name: 'Pharmacy', assignmentType: 'rule' }));
    const other = groceries({
      bankCategoryCode: 'HEALTHCARE-DRUG-STORES',
      bankCategoryLabel: 'Healthcare and Drug Stores',
    });
    const result = await resolvePcFinancialCategories([groceries(), other], 'a');
    expect(result.map((t) => t.resolvedMonarchCategory)).toEqual(['Uncategorized', 'Pharmacy']);
  });

  it('throws when the user cancels the selector', async () => {
    showMonarchCategorySelector.mockImplementation((_l, resolve) => resolve(null));
    await expect(resolvePcFinancialCategories([groceries()], 'a')).rejects.toThrow(/cancelled/);
  });

  it('does not prompt for transactions without a category group', async () => {
    const result = await resolvePcFinancialCategories(
      [groceries({ bankCategoryCode: null, bankCategoryLabel: null })],
      'a',
    );
    expect(showMonarchCategorySelector).not.toHaveBeenCalled();
    expect(result[0].resolvedMonarchCategory).toBe('Uncategorized');
  });

  it('falls back to the code when the label is missing', async () => {
    showMonarchCategorySelector.mockImplementation((_l, resolve) =>
      resolve({ name: 'Groceries', assignmentType: 'rule' }),
    );
    await resolvePcFinancialCategories([groceries({ bankCategoryLabel: null })], 'a');
    expect(showMonarchCategorySelector.mock.calls[0][0]).toBe('FOOD-GROCERIES');
  });

  it('marks all Uncategorized without prompting when skipCategorization is enabled', async () => {
    accountService.getAccountData.mockReturnValue({ skipCategorization: true });
    getCategoryMapping.mockReturnValue('Groceries');
    const result = await resolvePcFinancialCategories([groceries()], 'a');
    expect(result[0].resolvedMonarchCategory).toBe('Uncategorized');
    expect(monarchApi.getCategoriesAndGroups).not.toHaveBeenCalled();
  });

  it('marks unmapped groups Uncategorized when Monarch categories cannot be fetched', async () => {
    monarchApi.getCategoriesAndGroups.mockRejectedValue(new Error('offline'));
    const result = await resolvePcFinancialCategories([groceries()], 'a');
    expect(showMonarchCategorySelector).not.toHaveBeenCalled();
    expect(result[0].resolvedMonarchCategory).toBe('Uncategorized');
  });
});
