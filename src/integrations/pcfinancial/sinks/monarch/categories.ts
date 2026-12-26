/**
 * PC Financial category resolution.
 *
 * PC Financial tags each purchase with a merchant category group
 * (`merchantCategoryGroupCode`, e.g. `FOOD-GROCERIES`, plus a human-readable
 * `merchantCategoryGroupLabel`). Mappings to Monarch categories are stored
 * per group code (stable) and shown to the user by label.
 *
 * @module integrations/pcfinancial/sinks/monarch/categories
 */

import { debugLog, stringSimilarity } from '../../../../core/utils';
import monarchApi from '../../../../api/monarch';
import accountService from '../../../../services/common/accountService';
import { getCategoryMapping, setCategoryMapping } from '../../../../services/common/configStore';
import { handleCategorySelection, resolveFromSession } from '../../../../services/common/categorySelection';
import { calculateAllCategorySimilarities } from '../../../../mappers/category';
import { showMonarchCategorySelector } from '../../../../ui/components/categorySelector';
import type { SimilarityInfo } from '../../../../types/monarch';

const INTEGRATION_ID = 'pcfinancial';
const UNCATEGORIZED = 'Uncategorized';

/** Fields of a processed transaction that category resolution reads. */
export interface CategorizableTransaction {
  merchant: string;
  originalStatement: string;
  amount: number;
  date: string;
  /** Mapping key: `merchantCategoryGroupCode` */
  bankCategoryCode?: string | null;
  /** Display name: `merchantCategoryGroupLabel` */
  bankCategoryLabel?: string | null;
  resolvedMonarchCategory?: string;
  [key: string]: unknown;
}

interface MonarchCategoryItem {
  id: string;
  name: string;
  [key: string]: unknown;
}

interface CategorySelection {
  name?: string;
  assignmentType?: string;
  skipped?: boolean;
  skipAll?: boolean;
}

/**
 * Find a Monarch category whose name is a near-exact match for a label.
 *
 * @param label - Source category label
 * @param categories - Available Monarch categories
 * @returns Category name, or null when no match is confident enough
 */
function findAutoMatch(label: string, categories: MonarchCategoryItem[]): string | null {
  const normalized = label.toLowerCase().trim();
  if (!normalized) return null;

  let best: string | null = null;
  let bestScore = 0;
  for (const category of categories) {
    if (!category.name) continue;
    const score = stringSimilarity(normalized, category.name.toLowerCase());
    if (score > bestScore) {
      bestScore = score;
      best = category.name;
    }
  }
  return bestScore > 0.95 ? best : null;
}

/** Fetch Monarch categories, tolerating failure (everything becomes Uncategorized). */
async function fetchMonarchCategories(): Promise<MonarchCategoryItem[]> {
  try {
    const data = await monarchApi.getCategoriesAndGroups({ reuse: true });
    return (data.categories || []) as MonarchCategoryItem[];
  } catch (error) {
    debugLog('PC Financial: failed to fetch Monarch categories:', error);
    return [];
  }
}

/** Ask the user to pick a Monarch category for one PC Financial category group. */
async function promptForCategory(
  code: string,
  label: string,
  example: CategorizableTransaction,
  categories: MonarchCategoryItem[],
): Promise<CategorySelection> {
  const similarity: SimilarityInfo = calculateAllCategorySimilarities(label, categories);
  const details = {
    merchant: example.originalStatement || example.merchant,
    amount: example.amount,
    date: example.date,
  };
  const selection = await new Promise<CategorySelection | null>((resolve, reject) => {
    showMonarchCategorySelector(label, resolve, similarity, details).catch(reject);
  });
  if (!selection) throw new Error(`Category selection cancelled for "${label}" (${code}).`);
  return selection;
}

/**
 * Resolve Monarch categories for PC Financial transactions.
 *
 * Order per category group: stored mapping → near-exact auto-match → manual
 * prompt. Transactions without a category group (e.g. payments) are
 * Uncategorized and never prompt. The per-account `skipCategorization`
 * setting skips all prompting.
 *
 * @param transactions - Processed transactions
 * @param accountId - PC Financial account ID (for per-account settings)
 * @returns Transactions with `resolvedMonarchCategory` set
 */
export async function resolvePcFinancialCategories<T extends CategorizableTransaction>(
  transactions: T[],
  accountId: string,
): Promise<T[]> {
  if (!transactions || transactions.length === 0) return [];

  const accountData = accountService.getAccountData(INTEGRATION_ID, accountId) as Record<string, unknown> | null;
  if (accountData?.skipCategorization === true) {
    debugLog('PC Financial: skipCategorization enabled — all transactions Uncategorized');
    return transactions.map((tx) => ({ ...tx, resolvedMonarchCategory: UNCATEGORIZED }));
  }

  // First transaction seen for each category group, in order.
  const groups = new Map<string, T>();
  for (const tx of transactions) {
    if (tx.bankCategoryCode && !groups.has(tx.bankCategoryCode)) groups.set(tx.bankCategoryCode, tx);
  }

  const categories = await fetchMonarchCategories();
  const sessionMappings = new Map<string, string>();
  const oneTimeAssignments = new Map<string, string>();
  const resolved = new Map<string, string>();
  let skipAll = false;

  for (const [code, example] of groups) {
    const label = example.bankCategoryLabel || code;

    const stored = getCategoryMapping(INTEGRATION_ID, code);
    if (stored) {
      resolved.set(code, stored);
      continue;
    }

    const auto = findAutoMatch(label, categories);
    if (auto) {
      setCategoryMapping(INTEGRATION_ID, code, auto);
      resolved.set(code, auto);
      continue;
    }

    if (skipAll || categories.length === 0) {
      resolved.set(code, UNCATEGORIZED);
      continue;
    }

    const selection = await promptForCategory(code, label, example, categories);
    const outcome = handleCategorySelection({
      sourceKey: code,
      selection,
      sessionMappings,
      oneTimeAssignments,
      persist: (key, category) => setCategoryMapping(INTEGRATION_ID, key, category),
    });
    if (outcome.skipAll) skipAll = true;
    resolved.set(code, outcome.skipAll || outcome.skipped ? UNCATEGORIZED : outcome.assigned || UNCATEGORIZED);
  }

  return transactions.map((tx) => {
    const code = tx.bankCategoryCode;
    if (!code) return { ...tx, resolvedMonarchCategory: UNCATEGORIZED };
    const session = resolveFromSession({ sourceKey: code, oneTimeAssignments, sessionMappings });
    return { ...tx, resolvedMonarchCategory: session || resolved.get(code) || UNCATEGORIZED };
  });
}
