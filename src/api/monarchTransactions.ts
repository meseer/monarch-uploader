/**
 * Monarch Money API - Transaction Operations
 * Functions for querying, updating, and deleting transactions
 */

import { debugLog } from '../core/utils';
import { readOnce } from '../core/readCache';
import { callMonarchGraphQL } from './monarch';

// ============================================================
// Interfaces
// ============================================================

interface TransactionCategory {
  id: string;
  name: string;
  icon: string;
  group: {
    id: string;
    type: string;
    __typename?: string;
  };
  __typename?: string;
}

interface TransactionMerchant {
  name: string;
  id: string;
  transactionsCount: number;
  logoUrl: string | null;
  recurringTransactionStream: {
    frequency: string;
    isActive: boolean;
    __typename?: string;
  } | null;
  __typename?: string;
}

interface TransactionTag {
  id: string;
  name: string;
  color: string;
  order: number;
  __typename?: string;
}

interface TransactionAccount {
  id: string;
  displayName: string;
  icon: string;
  logoUrl: string | null;
  __typename?: string;
}

interface MonarchTransaction {
  id: string;
  amount: number;
  pending: boolean;
  date: string;
  hideFromReports: boolean;
  hiddenByAccount: boolean;
  plaidName: string;
  notes: string;
  isRecurring: boolean;
  reviewStatus: string | null;
  needsReview: boolean;
  isSplitTransaction: boolean;
  dataProviderDescription: string;
  attachments: Array<{ id: string; __typename?: string }>;
  goal: { id: string; name: string; __typename?: string } | null;
  savingsGoalEvent: {
    id: string;
    goal: { id: string; name: string; __typename?: string };
    __typename?: string;
  } | null;
  category: TransactionCategory;
  merchant: TransactionMerchant;
  tags: TransactionTag[];
  account: TransactionAccount;
  ownedByUser: {
    id: string;
    displayName: string;
    profilePictureUrl: string | null;
    __typename?: string;
  } | null;
  /**
   * Timestamp of an explicit ownership decision, or null when ownership is
   * inherited from the account.
   *
   * This is the ONLY way to tell a deliberate "Shared" choice from "never
   * touched": both report `ownedByUser: null`, but only the former has this
   * field set. Anything wanting to avoid overwriting a user's choice must check
   * it — see `services/common/ownerSync`.
   */
  ownershipOverriddenAt: string | null;
  __typename?: string;
}

interface GetTransactionsListOptions {
  accountIds: string[];
  startDate: string;
  endDate: string;
  tags?: string[] | null;
  limit?: number;
  offset?: number;
  orderBy?: string;
  transactionVisibility?: string;
}

interface TransactionListResult {
  totalCount: number;
  totalSelectableCount: number;
  results: MonarchTransaction[];
}

interface HouseholdTransactionTag {
  id: string;
  name: string;
  color: string;
  order: number;
  transactionCount?: number;
  __typename?: string;
}

interface GetHouseholdTransactionTagsOptions {
  search?: string | null;
  limit?: number | null;
  bulkParams?: Record<string, unknown> | null;
  includeTransactionCount?: boolean;
}

interface UpdateTransactionInput {
  amount?: number;
  notes?: string;
  category?: string;
  hideFromReports?: boolean;
  needsReview?: boolean;
  date?: string;
  [key: string]: unknown;
}

interface UpdatedTransaction {
  id: string;
  amount: number;
  pending: boolean;
  date: string;
  notes: string;
  category: { id: string; __typename?: string };
  merchant: { id: string; name: string; __typename?: string };
  tags: TransactionTag[];
  account: TransactionAccount;
  __typename?: string;
  [key: string]: unknown;
}

interface SetTransactionTagsResult {
  id: string;
  tags: Array<{ id: string; __typename?: string }>;
  __typename?: string;
}

// ============================================================
// Functions
// ============================================================

/**
 * Get transactions list from Monarch
 * Uses the Web_GetTransactionsList operation to retrieve filtered transactions.
 * @param options - Query options
 * @returns Transaction list with totalCount and results
 * @throws If required parameters are missing or API call fails
 */
export async function getTransactionsList(options: GetTransactionsListOptions): Promise<TransactionListResult> {
  const {
    accountIds,
    startDate,
    endDate,
    tags = null,
    limit = 100,
    offset = 0,
    orderBy = 'date',
    transactionVisibility = 'all_transactions',
  } = options || {};

  // Validate required parameters
  if (!accountIds || !Array.isArray(accountIds) || accountIds.length === 0) {
    throw new Error('accountIds is required and must be a non-empty array');
  }

  if (!startDate) {
    throw new Error('startDate is required (format: YYYY-MM-DD)');
  }

  if (!endDate) {
    throw new Error('endDate is required (format: YYYY-MM-DD)');
  }

  // Build filters object
  const filters: Record<string, unknown> = {
    accounts: accountIds,
    startDate,
    endDate,
    transactionVisibility,
  };

  // Add optional tags filter
  if (tags && Array.isArray(tags) && tags.length > 0) {
    filters.tags = tags;
  }

  debugLog('Getting transactions list with filters:', filters);

  const query = `query Web_GetTransactionsList($offset: Int, $limit: Int, $filters: TransactionFilterInput, $orderBy: TransactionOrdering) {
  allTransactions(filters: $filters) {
    totalCount
    totalSelectableCount
    results(offset: $offset, limit: $limit, orderBy: $orderBy) {
      id
      ...TransactionOverviewFields
      __typename
    }
    __typename
  }
}

fragment TransactionOverviewFields on Transaction {
  id
  amount
  pending
  date
  hideFromReports
  hiddenByAccount
  plaidName
  notes
  isRecurring
  reviewStatus
  needsReview
  isSplitTransaction
  dataProviderDescription
  attachments {
    id
    __typename
  }
  goal {
    id
    name
    __typename
  }
  savingsGoalEvent {
    id
    goal {
      id
      name
      __typename
    }
    __typename
  }
  category {
    id
    name
    icon
    group {
      id
      type
      __typename
    }
    __typename
  }
  merchant {
    name
    id
    transactionsCount
    logoUrl
    recurringTransactionStream {
      frequency
      isActive
      __typename
    }
    __typename
  }
  tags {
    id
    name
    color
    order
    __typename
  }
  account {
    id
    displayName
    icon
    logoUrl
    __typename
  }
  ownedByUser {
    id
    displayName
    profilePictureUrl
    __typename
  }
  ownershipOverriddenAt
  __typename
}`;

  const variables = {
    offset,
    limit,
    filters,
    orderBy,
  };

  const data = await callMonarchGraphQL('Web_GetTransactionsList', query, variables);

  debugLog(`Retrieved ${data.allTransactions.results.length} transactions (total: ${data.allTransactions.totalCount})`);

  return {
    totalCount: data.allTransactions.totalCount,
    totalSelectableCount: data.allTransactions.totalSelectableCount,
    results: data.allTransactions.results,
  };
}

/**
 * Get household transaction tags from Monarch
 * @param options - Query options
 * @returns Array of transaction tags
 */
export async function getHouseholdTransactionTags(
  options: GetHouseholdTransactionTagsOptions = {},
): Promise<HouseholdTransactionTag[]> {
  const { search = null, limit = null, bulkParams = null, includeTransactionCount = false } = options;

  const variables: Record<string, unknown> = {
    includeTransactionCount,
  };

  if (search !== null) {
    variables.search = search;
  }

  if (limit !== null) {
    variables.limit = limit;
  }

  if (bulkParams !== null) {
    variables.bulkParams = bulkParams;
  }

  debugLog('Getting household transaction tags with options:', variables);

  const query = `query Common_GetHouseholdTransactionTags($search: String, $limit: Int, $bulkParams: BulkTransactionDataParams, $includeTransactionCount: Boolean = false) {
  householdTransactionTags(
    search: $search
    limit: $limit
    bulkParams: $bulkParams
  ) {
    id
    name
    color
    order
    transactionCount @include(if: $includeTransactionCount)
    __typename
  }
}`;

  const data = await callMonarchGraphQL('Common_GetHouseholdTransactionTags', query, variables);

  debugLog(`Retrieved ${data.householdTransactionTags?.length || 0} transaction tags`);

  return data.householdTransactionTags || [];
}

/**
 * Get a tag by name (case-insensitive)
 * @param tagName - Tag name to search for
 * @returns Tag object or null if not found
 */
export async function getTagByName(tagName: string): Promise<HouseholdTransactionTag | null> {
  if (!tagName || typeof tagName !== 'string') {
    throw new Error('Tag name is required and must be a string');
  }

  debugLog(`Looking up tag by name: ${tagName}`);

  const normalizedSearchName = tagName.toLowerCase().trim();
  const findTag = (tags: HouseholdTransactionTag[]) =>
    tags.find((tag) => tag.name.toLowerCase().trim() === normalizedSearchName);

  // An upload can create the tag during a sync, so a list without it is loaded again
  const matchingTag = findTag(
    await readOnce(
      'monarch-tags',
      () => getHouseholdTransactionTags(),
      (tags) => findTag(tags) !== undefined,
    ),
  );

  if (matchingTag) {
    debugLog(`Found tag: ${matchingTag.name} (ID: ${matchingTag.id})`);
  } else {
    debugLog(`Tag not found: ${tagName}`);
  }

  return matchingTag || null;
}

/**
 * Update a transaction's details
 * Uses the Web_TransactionDrawerUpdateTransaction mutation to modify transaction properties.
 * @param transactionId - Transaction ID to update (required)
 * @param updates - Fields to update
 * @returns Updated transaction object
 * @throws If transaction ID is missing or update fails
 */
export async function updateTransaction(
  transactionId: string,
  updates: UpdateTransactionInput = {},
): Promise<UpdatedTransaction> {
  if (!transactionId) {
    throw new Error('Transaction ID is required');
  }

  const input = {
    id: transactionId,
    ...updates,
  };

  debugLog('Updating transaction:', input);

  const query = `mutation Web_TransactionDrawerUpdateTransaction($input: UpdateTransactionMutationInput!) {
  updateTransaction(input: $input) {
    transaction {
      id
      ...TransactionDrawerFields
      __typename
    }
    errors {
      ...PayloadErrorFields
      __typename
    }
    __typename
  }
}

fragment TransactionDrawerSplitMessageFields on Transaction {
  id
  amount
  merchant {
    id
    name
    __typename
  }
  category {
    id
    icon
    name
    __typename
  }
  __typename
}

fragment OriginalTransactionFields on Transaction {
  id
  date
  amount
  merchant {
    id
    name
    __typename
  }
  __typename
}

fragment AccountLinkFields on Account {
  id
  displayName
  icon
  logoUrl
  id
  __typename
}

fragment TransactionOverviewFields on Transaction {
  id
  amount
  pending
  date
  hideFromReports
  hiddenByAccount
  plaidName
  notes
  isRecurring
  reviewStatus
  needsReview
  isSplitTransaction
  dataProviderDescription
  attachments {
    id
    __typename
  }
  goal {
    id
    name
    __typename
  }
  savingsGoalEvent {
    id
    goal {
      id
      name
      __typename
    }
    __typename
  }
  category {
    id
    name
    icon
    group {
      id
      type
      __typename
    }
    __typename
  }
  merchant {
    name
    id
    transactionsCount
    logoUrl
    recurringTransactionStream {
      frequency
      isActive
      __typename
    }
    __typename
  }
  tags {
    id
    name
    color
    order
    __typename
  }
  account {
    id
    displayName
    icon
    logoUrl
    __typename
  }
  ownedByUser {
    id
    displayName
    profilePictureUrl
    __typename
  }
  __typename
}

fragment TransactionDrawerFields on Transaction {
  id
  amount
  pending
  isRecurring
  date
  originalDate
  hideFromReports
  needsReview
  reviewedAt
  reviewedByUser {
    id
    name
    __typename
  }
  plaidName
  notes
  hasSplitTransactions
  isSplitTransaction
  isManual
  updatedByRetailSync
  splitTransactions {
    id
    ...TransactionDrawerSplitMessageFields
    __typename
  }
  originalTransaction {
    id
    updatedByRetailSync
    ...OriginalTransactionFields
    __typename
  }
  attachments {
    id
    extension
    sizeBytes
    filename
    originalAssetUrl
    __typename
  }
  account {
    id
    hideTransactionsFromReports
    ownedByUser {
      id
      __typename
    }
    ...AccountLinkFields
    __typename
  }
  category {
    id
    __typename
  }
  goal {
    id
    __typename
  }
  savingsGoalEvent {
    id
    goal {
      id
      __typename
    }
    account {
      id
      __typename
    }
    __typename
  }
  merchant {
    id
    name
    transactionCount
    logoUrl
    hasActiveRecurringStreams
    recurringTransactionStream {
      id
      frequency
      __typename
    }
    __typename
  }
  tags {
    id
    name
    color
    order
    __typename
  }
  needsReviewByUser {
    id
    __typename
  }
  ownedByUser {
    id
    __typename
  }
  ownershipOverriddenAt
  ...TransactionOverviewFields
  __typename
}

fragment PayloadErrorFields on PayloadError {
  fieldErrors {
    field
    messages
    __typename
  }
  message
  code
  __typename
}`;

  const result = await callMonarchGraphQL('Web_TransactionDrawerUpdateTransaction', query, { input });

  if (result.updateTransaction.errors) {
    const errorMsg = result.updateTransaction.errors.message || 'Failed to update transaction';
    throw new Error(errorMsg);
  }

  debugLog(`Successfully updated transaction: ${result.updateTransaction.transaction.id}`);
  return result.updateTransaction.transaction;
}

/**
 * Set tags on a transaction (replaces all existing tags)
 * Use this to add, update, or remove tags from a transaction.
 * To remove all tags, pass an empty array.
 * @param transactionId - Transaction ID to update
 * @param tagIds - Array of tag IDs (empty array to remove all tags)
 * @returns Updated transaction object with tags
 * @throws If transactionId is missing or API call fails
 */
export async function setTransactionTags(
  transactionId: string,
  tagIds: string[] = [],
): Promise<SetTransactionTagsResult> {
  if (!transactionId) {
    throw new Error('Transaction ID is required');
  }

  if (!Array.isArray(tagIds)) {
    throw new Error('tagIds must be an array');
  }

  debugLog('Setting transaction tags:', { transactionId, tagIds });

  const query = `mutation Web_SetTransactionTags($input: SetTransactionTagsInput!) {
  setTransactionTags(input: $input) {
    errors {
      ...PayloadErrorFields
      __typename
    }
    transaction {
      id
      tags {
        id
        __typename
      }
      __typename
    }
    __typename
  }
}

fragment PayloadErrorFields on PayloadError {
  fieldErrors {
    field
    messages
    __typename
  }
  message
  code
  __typename
}`;

  const result = await callMonarchGraphQL('Web_SetTransactionTags', query, {
    input: {
      transactionId,
      tagIds,
    },
  });

  if (result.setTransactionTags.errors) {
    const errorMsg = result.setTransactionTags.errors.message || 'Failed to set transaction tags';
    throw new Error(errorMsg);
  }

  debugLog(`Successfully set tags for transaction: ${transactionId}`);
  return result.setTransactionTags.transaction;
}

/**
 * Delete a transaction
 * @param transactionId - Transaction ID to delete
 * @returns True if deleted successfully
 * @throws If transactionId is missing or deletion fails
 */
export async function deleteTransaction(transactionId: string): Promise<boolean> {
  if (!transactionId) {
    throw new Error('Transaction ID is required');
  }

  debugLog(`Deleting transaction: ${transactionId}`);

  const result = await callMonarchGraphQL(
    'Common_DeleteTransactionMutation',
    `mutation Common_DeleteTransactionMutation($input: DeleteTransactionMutationInput!) {
      deleteTransaction(input: $input) {
        deleted
        errors {
          ...PayloadErrorFields
          __typename
        }
        __typename
      }
    }
    
    fragment PayloadErrorFields on PayloadError {
      fieldErrors {
        field
        messages
        __typename
      }
      message
      code
      __typename
    }`,
    { input: { transactionId } },
  );

  if (result.deleteTransaction.errors) {
    const errorMsg = result.deleteTransaction.errors.message || 'Failed to delete transaction';
    throw new Error(errorMsg);
  }

  debugLog(`Successfully deleted transaction: ${transactionId}`);
  return result.deleteTransaction.deleted;
}
