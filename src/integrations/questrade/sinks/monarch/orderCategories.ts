/**
 * Questrade order action → Monarch category.
 *
 * Activity rows get their category from the transaction rules. Orders are
 * mapped by action ("Buy", "Sell"...): saved mappings and close name matches
 * apply on their own, and the user is asked once about the rest.
 *
 * @module integrations/questrade/sinks/monarch/orderCategories
 */

import { debugLog } from '../../../../core/utils';
import monarchApi from '../../../../api/monarch';
import accountService from '../../../../services/common/accountService';
import { handleCategorySelection, resolveFromSession } from '../../../../services/common/categorySelection';
import {
  applyCategoryMapping,
  saveUserCategorySelection,
  calculateAllCategorySimilarities,
} from '../../../../mappers/category';
import { showMonarchCategorySelector } from '../../../../ui/components/categorySelector';
import type { ProcessedQuestradeTransaction } from './transactions';

type MonarchCategoryList = NonNullable<Parameters<typeof calculateAllCategorySimilarities>[1]>;

/** Category for each order action, by upper-cased action */
type ActionCategories = Map<string, string>;

async function loadMonarchCategories(): Promise<MonarchCategoryList> {
  try {
    const { categories } = await monarchApi.getCategoriesAndGroups({ reuse: true });
    return (categories || []) as unknown as MonarchCategoryList;
  } catch (error) {
    debugLog('[Questrade] Could not load Monarch categories:', error);
    return [];
  }
}

/** The saved or automatic mapping of an action, or null when the user has to choose */
function knownCategory(action: string, categories: MonarchCategoryList): string | null {
  const mapping = applyCategoryMapping(action, categories);
  return typeof mapping === 'string' ? mapping : null;
}

/** Show the category selector for an action, with one of its orders as the example */
async function askForCategory(
  action: string,
  example: ProcessedQuestradeTransaction,
  categories: MonarchCategoryList,
): Promise<Record<string, unknown>> {
  const selection = await new Promise<Record<string, unknown> | null>((resolve, reject) => {
    showMonarchCategorySelector(action, resolve, calculateAllCategorySimilarities(action, categories), {
      merchant: example.merchant,
      amount: Math.abs(example.amount),
      date: example.date,
    }).catch(reject);
  });
  if (!selection) throw new Error(`Category selection cancelled for "${action}".`);
  return selection;
}

/**
 * Resolve each order action once, asking where needed.
 * @throws When the user closes the selector
 */
async function resolveActions(orders: ProcessedQuestradeTransaction[]): Promise<ActionCategories> {
  const categories = await loadMonarchCategories();
  const resolved: ActionCategories = new Map();
  const sessionMappings = new Map<string, string>();
  const oneTimeAssignments = new Map<string, string>();
  let skipAll = false;

  for (const order of orders) {
    const action = order.orderAction as string;
    const sourceKey = action.toUpperCase();
    if (resolved.has(sourceKey)) continue;

    const known = knownCategory(action, categories);
    if (!known && !skipAll) {
      const outcome = handleCategorySelection({
        sourceKey,
        persistKey: action,
        selection: await askForCategory(action, order, categories),
        sessionMappings,
        oneTimeAssignments,
        persist: (key, category) => saveUserCategorySelection(key, category),
      });
      skipAll = Boolean(outcome.skipAll);
    }
    resolved.set(
      sourceKey,
      known ?? resolveFromSession({ sourceKey, oneTimeAssignments, sessionMappings }) ?? 'Uncategorized',
    );
  }
  return resolved;
}

/**
 * Set the Monarch category of each transaction about to be uploaded.
 *
 * With the account's "skip categorization" setting on, orders are left
 * Uncategorized without asking.
 *
 * @param transactions - Processed transactions
 * @param accountId - Questrade account ID, for the account's settings
 * @returns The transactions with `resolvedMonarchCategory` set
 */
export async function resolveQuestradeCategories(
  transactions: ProcessedQuestradeTransaction[],
  accountId: string,
): Promise<ProcessedQuestradeTransaction[]> {
  const orders = transactions.filter((tx) => tx.orderAction);
  const skip = accountService.getAccountData('questrade', accountId)?.skipCategorization === true;
  const byAction = orders.length > 0 && !skip ? await resolveActions(orders) : new Map<string, string>();

  return transactions.map((tx) => ({
    ...tx,
    resolvedMonarchCategory: tx.autoCategory ?? byAction.get((tx.orderAction ?? '').toUpperCase()) ?? 'Uncategorized',
  }));
}
