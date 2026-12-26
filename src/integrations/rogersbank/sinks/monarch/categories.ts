/**
 * Rogers Bank → Monarch category resolution
 *
 * Rogers Bank sends a merchant category with each activity ("Restaurants",
 * "Grocery Stores"...). Each one is mapped to a Monarch category once: saved
 * mappings and close name matches apply on their own, and the user is asked
 * about the rest. Mappings live in `rogersbank_config` keyed by the upper-cased
 * bank category (see mappers/category.ts).
 *
 * Fees and cash advances, which Rogers classifies itself, are categorized
 * without asking.
 *
 * @module integrations/rogersbank/sinks/monarch/categories
 */

import { debugLog } from '../../../../core/utils';
import { INTEGRATIONS } from '../../../../core/integrationCapabilities';
import monarchApi from '../../../../api/monarch';
import accountService from '../../../../services/common/accountService';
import { handleCategorySelection, resolveFromSession } from '../../../../services/common/categorySelection';
import {
  applyCategoryMapping,
  saveUserCategorySelection,
  calculateAllCategorySimilarities,
} from '../../../../mappers/category';
import { showMonarchCategorySelector } from '../../../../ui/components/categorySelector';
import toast from '../../../../ui/toast';
import type { ProcessedRogersTransaction } from './transactions';

/** Monarch categories as the category mapper takes them */
type MonarchCategoryList = NonNullable<Parameters<typeof calculateAllCategorySimilarities>[1]>;

/** A bank category the user has to map, with a transaction to show as an example */
interface CategoryToResolve {
  bankCategory: string;
  exampleTransaction: ProcessedRogersTransaction;
}

/** Category selections made during this sync */
interface SessionSelections {
  sessionMappings: Map<string, string>;
  oneTimeAssignments: Map<string, string>;
  skipAll: boolean;
}

/** Monarch categories for matching and the selector; empty if they cannot be loaded */
async function loadMonarchCategories(): Promise<MonarchCategoryList> {
  try {
    const categoryData = await monarchApi.getCategoriesAndGroups({ reuse: true });
    return (categoryData.categories || []) as unknown as MonarchCategoryList;
  } catch (error) {
    debugLog('[rogersbank] Failed to fetch categories from Monarch:', error);
    return [];
  }
}

/** Bank categories with no saved or automatic mapping, one example transaction each */
function findCategoriesToResolve(
  transactions: ProcessedRogersTransaction[],
  availableCategories: MonarchCategoryList,
): CategoryToResolve[] {
  const seen = new Set<string>();
  const toResolve: CategoryToResolve[] = [];

  transactions.forEach((tx) => {
    if (tx.autoCategory || seen.has(tx.bankCategory)) return;
    seen.add(tx.bankCategory);

    const mapping = applyCategoryMapping(tx.bankCategory, availableCategories);
    if (mapping && typeof mapping === 'object' && mapping.needsManualSelection) {
      toResolve.push({ bankCategory: tx.bankCategory, exampleTransaction: tx });
    }
  });

  return toResolve;
}

/**
 * Ask the user to map each unmapped bank category. A rule is saved for later
 * syncs; a one-time choice applies to this sync only. "Skip all" stops asking.
 * @throws When the user closes the selector
 */
async function promptForCategories(
  toResolve: CategoryToResolve[],
  availableCategories: MonarchCategoryList,
): Promise<SessionSelections> {
  const selections: SessionSelections = { sessionMappings: new Map(), oneTimeAssignments: new Map(), skipAll: false };
  if (toResolve.length === 0) return selections;

  toast.show(`Resolving ${toResolve.length} categories...`, 'debug');

  for (const { bankCategory, exampleTransaction } of toResolve) {
    const similarityData = calculateAllCategorySimilarities(bankCategory, availableCategories);
    const transactionDetails = {
      merchant: exampleTransaction.originalStatement || exampleTransaction.merchant || 'Unknown',
      amount: exampleTransaction.amount,
      date: exampleTransaction.date,
    };

    const selectedCategory = await new Promise<Record<string, unknown> | null>((resolve, reject) => {
      showMonarchCategorySelector(bankCategory, resolve, similarityData, transactionDetails).catch(reject);
    });
    if (!selectedCategory) {
      throw new Error(`Category selection cancelled for "${bankCategory}".`);
    }

    const outcome = handleCategorySelection({
      sourceKey: bankCategory.toUpperCase(),
      persistKey: bankCategory,
      selection: selectedCategory,
      sessionMappings: selections.sessionMappings,
      oneTimeAssignments: selections.oneTimeAssignments,
      persist: (key, category) => saveUserCategorySelection(key, category),
    });

    if (outcome.skipAll) {
      debugLog('[rogersbank] "Skip all" chosen: remaining unmapped categories stay Uncategorized');
      selections.skipAll = true;
      break;
    }
    if (outcome.skipped) {
      debugLog(`[rogersbank] Skipped categorization for "${bankCategory}"`);
    }
  }

  return selections;
}

/** The Monarch category for one transaction after any prompts */
function resolveOne(
  tx: ProcessedRogersTransaction,
  availableCategories: MonarchCategoryList,
  selections: SessionSelections,
): string {
  if (tx.autoCategory) return tx.autoCategory;

  const sessionCategory = resolveFromSession({
    sourceKey: tx.bankCategory.toUpperCase(),
    oneTimeAssignments: selections.oneTimeAssignments,
    sessionMappings: selections.sessionMappings,
  });
  if (sessionCategory) return sessionCategory;

  const mapping = applyCategoryMapping(tx.bankCategory, availableCategories);
  return typeof mapping === 'string' ? mapping : 'Uncategorized';
}

/**
 * Resolve the Monarch category of each transaction.
 *
 * With the account's "skip categorization" setting on, every transaction is
 * left Uncategorized without asking.
 *
 * @param transactions - Processed transactions about to be uploaded
 * @param accountId - Rogers Bank account ID, for the account's settings
 * @returns The transactions with `resolvedMonarchCategory` set
 */
export async function resolveRogersCategories(
  transactions: ProcessedRogersTransaction[],
  accountId: string,
): Promise<ProcessedRogersTransaction[]> {
  if (!transactions || transactions.length === 0) return [];

  const accountData = accountService.getAccountData(INTEGRATIONS.ROGERSBANK, accountId);
  if (accountData?.skipCategorization === true) {
    debugLog('[rogersbank] Skip categorization on: every transaction is Uncategorized');
    return transactions.map((tx) => ({ ...tx, resolvedMonarchCategory: 'Uncategorized' }));
  }

  const availableCategories = await loadMonarchCategories();
  const selections = await promptForCategories(
    findCategoriesToResolve(transactions, availableCategories),
    availableCategories,
  );

  return transactions.map((tx) => ({
    ...tx,
    resolvedMonarchCategory: resolveOne(tx, availableCategories, selections),
  }));
}
