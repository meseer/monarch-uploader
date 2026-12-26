/**
 * Wealthsimple API Client
 * Handles API communication with Wealthsimple GraphQL API
 */

import { debugLog, formatDate } from '../../../core/utils';
import { getAccountTypeDisplayName } from '../accountTypes';
import { checkAuth, setupTokenMonitoring } from './auth';
import { makeGraphQLQuery } from './graphql';
import { fetchBalanceHistory, fetchIdentityPositions } from './positions';
import { fetchCreditCardAccountSummary, fetchCreditCardActivity } from './creditCard';
import {
  fetchFundingIntents,
  fetchFundingIntentStatusSummary,
  fetchInternalTransfer,
  fetchFundsTransfer,
} from './funding';
import {
  fetchActivityByOrdersServiceOrderId,
  fetchExtendedOrder,
  fetchCorporateActionChildActivities,
  fetchShortOptionPositionExpiryDetail,
  fetchSecurity,
  fetchAccountCurrentFinancialPositions,
  fetchAccountsWithBalance,
  fetchSpendTransactions,
  fetchCryptoOrder,
} from './queries';

//    Interfaces

interface WealthsimpleApiAccount {
  id: string;
  type: string;
  nickname: string;
  needsNicknameEnrichment: boolean;
  currency: string;
  branch?: string;
  rawType?: string;
  createdAt?: string;
}

interface WealthsimpleBalanceResult {
  amount: number;
  currency: string;
}

interface WealthsimpleBalancesResponse {
  success: boolean;
  balances: Map<string, WealthsimpleBalanceResult | null>;
  error?: string;
}

interface WealthsimpleTransaction {
  accountId?: string;
  canonicalId?: string;
  amount?: string;
  currency?: string;
  type?: string;
  subType?: string;
  status?: string;
  occurredAt?: string;
  spendMerchant?: string;
  assetSymbol?: string;
  assetQuantity?: string;
  securityId?: string;
  [key: string]: unknown;
}

//    Functions

/**
 * Generate default account name from account type and last 4 characters/digits
 * Format: "Wealthsimple {Display Name} ({last4})"
 * Example: "Wealthsimple Credit Card (6903)"
 *
 * Note: For credit cards, the last4 should be from cardNumberLast4Digits (API).
 * For other accounts, it's the last 4 characters of the account ID.
 *
 * @param unifiedType - Unified account type (e.g., 'CREDIT_CARD', 'MANAGED_TFSA')
 * @param last4 - Last 4 digits/characters to display
 * @returns Generated account name
 */
function generateAccountName(unifiedType: string, last4: string): string {
  const displayName = getAccountTypeDisplayName(unifiedType);
  return `Wealthsimple ${displayName} (${last4})`;
}

/**
 * Enrich credit card account nicknames with actual card last 4 digits
 * For credit cards that need nickname enrichment (no user-set nickname),
 * fetches the credit card summary to get the actual card's last 4 digits
 * @param accounts - Array of account objects from fetchAccounts
 * @returns Array of accounts with enriched nicknames
 */
async function enrichCreditCardNicknames(accounts: WealthsimpleApiAccount[]): Promise<WealthsimpleApiAccount[]> {
  const enrichedAccounts: WealthsimpleApiAccount[] = [];

  for (const account of accounts) {
    if (account.needsNicknameEnrichment) {
      try {
        debugLog(`Enriching credit card nickname for account ${account.id}...`);
        const creditCardSummary = await fetchCreditCardAccountSummary(account.id);

        // Get the first card's last 4 digits
        const cardLast4 = creditCardSummary.currentCards?.[0]?.cardNumberLast4Digits;

        if (cardLast4) {
          // Update nickname with actual card last 4 digits
          const enrichedNickname = generateAccountName(account.type, cardLast4);
          debugLog(`Enriched credit card nickname: ${enrichedNickname}`);

          enrichedAccounts.push({
            ...account,
            nickname: enrichedNickname,
            needsNicknameEnrichment: false, // Mark as enriched
          });
        } else {
          debugLog(`No card last 4 digits found for account ${account.id}, using default nickname`);
          enrichedAccounts.push(account);
        }
      } catch (error) {
        debugLog(`Failed to enrich credit card nickname for ${account.id}:`, error);
        // Keep original account data if enrichment fails
        enrichedAccounts.push(account);
      }
    } else {
      // Non-credit card accounts or accounts with user nicknames - no enrichment needed
      enrichedAccounts.push(account);
    }
  }

  return enrichedAccounts;
}

/** All open accounts, with credit cards named by their last 4 digits */
async function fetchNamedAccounts(): Promise<WealthsimpleApiAccount[]> {
  return enrichCreditCardNicknames(await fetchAccounts());
}

/**
 * GraphQL query for listing all accounts on an identity.
 * Paginated via the `cursor` variable — see fetchAccounts().
 */
const FETCH_ALL_ACCOUNTS_QUERY = `query FetchAllAccounts($identityId: ID!, $filter: AccountsFilter = {}, $pageSize: Int = 25, $cursor: String) {
  identity(id: $identityId) {
    id
    accounts(filter: $filter, first: $pageSize, after: $cursor) {
      pageInfo {
        hasNextPage
        endCursor
        __typename
      }
      edges {
        cursor
        node {
          id
          archivedAt
          status
          unifiedAccountType
          type
          nickname
          currency
          branch
          createdAt
          __typename
        }
        __typename
      }
      __typename
    }
    __typename
  }
}`;

/** Accounts requested per page. */
const ACCOUNTS_PAGE_SIZE = 50;

/**
 * Maximum pages to request when listing accounts.
 * Guards against an infinite loop if the API ever returns a non-advancing cursor.
 * At ACCOUNTS_PAGE_SIZE=50 this allows up to 1000 accounts.
 */
const ACCOUNTS_MAX_PAGES = 20;

/**
 * Map a raw account edge node to our account shape.
 * @param account - Raw account node from the FetchAllAccounts response
 * @returns Normalized account object
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapAccountNode(account: any): WealthsimpleApiAccount {
  const unifiedType = account.unifiedAccountType || account.type;

  // For accounts with user-set nicknames, use them
  // For accounts without nicknames, generate default name using last 4 of account ID
  // Note: For credit cards, enrichCreditCardNicknames will update
  // the nickname with the actual card's last 4 digits
  const nickname = account.nickname || generateAccountName(unifiedType, account.id.slice(-4));

  return {
    id: account.id,
    type: unifiedType,
    nickname,
    // Flag to indicate if this account needs nickname enrichment (credit card without user nickname)
    needsNicknameEnrichment: !account.nickname && unifiedType === 'CREDIT_CARD',
    currency: account.currency,
    branch: account.branch,
    rawType: account.type,
    createdAt: account.createdAt,
  };
}

/**
 * Fetch a single page of accounts.
 * @param cursor - Opaque cursor from the previous page, or null for the first page
 * @returns Raw edges plus the next cursor (null when there are no further pages)
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchAccountsPage(cursor: string | null): Promise<{ edges: any[]; nextCursor: string | null }> {
  // Only send `cursor` when we actually have one — the API treats an empty
  // string differently from an absent value.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const variables: Record<string, any> = {
    filter: {},
    pageSize: ACCOUNTS_PAGE_SIZE,
  };
  if (cursor) {
    variables.cursor = cursor;
  }

  const response = await makeGraphQLQuery('FetchAllAccounts', FETCH_ALL_ACCOUNTS_QUERY, variables);

  const connection = response?.identity?.accounts;
  if (!connection) {
    debugLog('No accounts data in response');
    return { edges: [], nextCursor: null };
  }

  const edges = Array.isArray(connection.edges) ? connection.edges : [];

  // Only continue when the API explicitly reports another page AND gives us a
  // cursor to advance with. A missing pageInfo terminates pagination.
  const pageInfo = connection.pageInfo;
  const nextCursor = pageInfo?.hasNextPage === true && pageInfo.endCursor ? pageInfo.endCursor : null;

  return { edges, nextCursor };
}

/**
 * Fetch all Wealthsimple accounts using GraphQL.
 * Walks every page of the accounts connection so users with more than
 * ACCOUNTS_PAGE_SIZE accounts are not silently truncated.
 * @returns Array of open, non-archived account objects
 */
async function fetchAccounts(): Promise<WealthsimpleApiAccount[]> {
  try {
    debugLog('Fetching Wealthsimple accounts via GraphQL...');

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const allEdges: any[] = [];
    let cursor: string | null = null;
    let pageCount = 0;

    do {
      const { edges, nextCursor } = await fetchAccountsPage(cursor);
      allEdges.push(...edges);
      pageCount += 1;

      // Stop if the cursor did not advance — protects against a stuck cursor
      // returning the same page forever.
      if (nextCursor && nextCursor === cursor) {
        debugLog('Accounts pagination cursor did not advance, stopping');
        break;
      }

      cursor = nextCursor;

      if (cursor && pageCount >= ACCOUNTS_MAX_PAGES) {
        debugLog(`Reached accounts pagination cap of ${ACCOUNTS_MAX_PAGES} pages, stopping`);
        break;
      }
    } while (cursor);

    debugLog(`Fetched ${allEdges.length} account edge(s) across ${pageCount} page(s)`);

    // Filter and map accounts
    const accounts = allEdges
      .filter((edge) => {
        const account = edge?.node;
        return account && account.status === 'open' && account.archivedAt === null;
      })
      .map((edge) => mapAccountNode(edge.node));

    debugLog(`Fetched ${accounts.length} active Wealthsimple accounts`, accounts);
    return accounts;
  } catch (error) {
    debugLog('Error fetching Wealthsimple accounts:', error);
    throw error;
  }
}

/**
 * Fetch current balances for multiple accounts
 * Handles credit cards separately using FetchCreditCardAccountSummary API
 * since FetchAccountCombinedFinancialsPreload doesn't work for credit cards
 *
 * @param accounts - Array of account objects with {id, type} properties
 * @returns Object with success status and balances map
 */
async function fetchAccountBalances(
  accounts: Array<{ id: string; type?: string | null; currency?: string }>,
): Promise<WealthsimpleBalancesResponse> {
  try {
    if (!accounts || accounts.length === 0) {
      debugLog('No accounts provided for balance fetch');
      return { success: false, balances: new Map(), error: 'No accounts provided' };
    }

    debugLog(`Fetching balances for ${accounts.length} Wealthsimple account(s)...`);

    // Separate credit cards from other accounts
    const creditCardAccounts = accounts.filter((acc) => acc.type === 'CREDIT_CARD');
    const otherAccounts = accounts.filter((acc) => acc.type !== 'CREDIT_CARD');

    debugLog(`Account split: ${creditCardAccounts.length} credit card(s), ${otherAccounts.length} other account(s)`);

    const balances = new Map();

    // Fetch credit card balances using FetchCreditCardAccountSummary
    if (creditCardAccounts.length > 0) {
      debugLog(`Fetching balances for ${creditCardAccounts.length} credit card(s)...`);

      for (const creditCard of creditCardAccounts) {
        try {
          const summary = await fetchCreditCardAccountSummary(creditCard.id);

          if (summary?.balance?.current !== undefined) {
            const amount =
              typeof summary.balance.current === 'string'
                ? parseFloat(summary.balance.current)
                : summary.balance.current;

            if (!isNaN(amount)) {
              // Negate credit card balance: Wealthsimple returns positive (amount owed),
              // but Monarch expects negative (liability)
              const negatedAmount = -amount;
              balances.set(creditCard.id, {
                amount: negatedAmount,
                currency: creditCard.currency || 'CAD', // Default to CAD for credit cards
              });
              debugLog(`Fetched credit card balance for ${creditCard.id}: ${negatedAmount} (raw: ${amount})`);
            } else {
              debugLog(`Invalid credit card balance data for ${creditCard.id}`);
              balances.set(creditCard.id, null);
            }
          } else {
            debugLog(`No balance data in credit card summary for ${creditCard.id}`);
            balances.set(creditCard.id, null);
          }
        } catch (error) {
          debugLog(`Error fetching credit card balance for ${creditCard.id}:`, error);
          balances.set(creditCard.id, null);
        }
      }
    }

    // Fetch other account balances using FetchAccountCombinedFinancialsPreload
    if (otherAccounts.length > 0) {
      debugLog(`Fetching balances for ${otherAccounts.length} non-credit-card account(s)...`);

      const query = `query FetchAccountCombinedFinancialsPreload($ids: [String!]!, $currency: Currency, $startDate: Date) {
  accounts(ids: $ids) {
    id
    financials {
      currentCombined(currency: $currency) {
        id
        netDepositsV2 {
          ...Money
          __typename
        }
        netLiquidationValueV2 {
          ...Money
          __typename
        }
        simpleReturns(referenceDate: $startDate) {
          ...Returns
          __typename
        }
        __typename
      }
      __typename
    }
    __typename
  }
}

fragment Money on Money {
  amount
  cents
  currency
  __typename
}

fragment Returns on SimpleReturns {
  amount {
    ...Money
    __typename
  }
  asOf
  rate
  referenceDate
  __typename
}`;

      const variables = {
        ids: otherAccounts.map((acc) => acc.id),
      };

      const response = await makeGraphQLQuery('FetchAccountCombinedFinancialsPreload', query, variables);

      if (response && response.accounts) {
        response.accounts.forEach((account) => {
          if (account.financials?.currentCombined?.netLiquidationValueV2) {
            const balanceData = account.financials.currentCombined.netLiquidationValueV2;
            const amount = parseFloat(balanceData.amount);

            if (!isNaN(amount) && balanceData.currency) {
              balances.set(account.id, {
                amount,
                currency: balanceData.currency,
              });
              debugLog(`Fetched balance for ${account.id}: ${balanceData.currency} ${amount}`);
            } else {
              debugLog(`Invalid balance data for ${account.id}`);
              balances.set(account.id, null);
            }
          } else {
            debugLog(`No balance data available for ${account.id}`);
            balances.set(account.id, null);
          }
        });
      } else {
        debugLog('No accounts data in balance response for non-credit-card accounts');
        // Set null for all non-credit-card accounts that failed
        otherAccounts.forEach((acc) => {
          if (!balances.has(acc.id)) {
            balances.set(acc.id, null);
          }
        });
      }
    }

    debugLog(`Successfully fetched balances for ${balances.size} account(s)`);
    return { success: true, balances };
  } catch (error) {
    debugLog('Error fetching account balances:', error);
    return { success: false, balances: new Map(), error: (error as Error).message };
  }
}

/**
 * Fetch account balance for a specific account
 * @param accountId - Account ID
 * @param accountType - Account type (e.g., 'CREDIT_CARD', 'MANAGED_TFSA')
 * @param currency - Account currency (e.g., 'CAD')
 * @returns Account balance data
 */
async function fetchAccountBalance(
  accountId: string,
  accountType: string | null = null,
  currency: string = 'CAD',
): Promise<WealthsimpleBalanceResult> {
  try {
    debugLog(`Fetching balance for Wealthsimple account ${accountId}...`);

    // Use the batch API for single account - pass account object with type info
    const result = await fetchAccountBalances([
      {
        id: accountId,
        type: accountType,
        currency,
      },
    ]);

    if (!result.success) {
      throw new Error(result.error || 'Failed to fetch balance');
    }

    const balance = result.balances.get(accountId);
    if (!balance) {
      throw new Error('Balance not available for account');
    }

    debugLog(`Fetched balance for account ${accountId}: ${balance.currency} ${balance.amount}`);
    return balance;
  } catch (error) {
    debugLog(`Error fetching balance for account ${accountId}:`, error);
    throw error;
  }
}

/**
 * Fetch account transactions using paginated GraphQL operation
 * Loads all pages until reaching transactions older than startDate
 * @param accountId - Account ID
 * @param startDate - Start date in YYYY-MM-DD format (local timezone)
 * @returns Array of transaction objects with all Activity fields
 */
async function fetchTransactions(accountId: string, startDate: string): Promise<WealthsimpleTransaction[]> {
  try {
    if (!accountId) {
      throw new Error('Account ID is required');
    }

    if (!startDate) {
      throw new Error('Start date is required');
    }

    // Validate startDate format (YYYY-MM-DD)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      throw new Error('Start date must be in YYYY-MM-DD format');
    }

    debugLog(`Fetching transactions for Wealthsimple account ${accountId} from ${startDate}...`);

    const query = `query FetchActivityFeedItems($first: Int, $cursor: Cursor, $condition: ActivityCondition, $orderBy: [ActivitiesOrderBy!] = OCCURRED_AT_DESC) {
  activityFeedItems(
    first: $first
    after: $cursor
    condition: $condition
    orderBy: $orderBy
  ) {
    edges {
      node {
        ...Activity
        __typename
      }
      __typename
    }
    pageInfo {
      hasNextPage
      endCursor
      __typename
    }
    __typename
  }
}

fragment Activity on ActivityFeedItem {
  accountId
  aftOriginatorName
  aftTransactionCategory
  aftTransactionType
  amount
  amountSign
  assetQuantity
  assetSymbol
  canonicalId
  currency
  eTransferEmail
  eTransferName
  externalCanonicalId
  groupId
  identityId
  institutionName
  occurredAt
  p2pHandle
  p2pMessage
  spendMerchant
  securityId
  billPayCompanyName
  billPayPayeeNickname
  redactedExternalAccountNumber
  opposingAccountId
  status
  subType
  type
  strikePrice
  contractType
  expiryDate
  chequeNumber
  provisionalCreditAmount
  primaryBlocker
  interestRate
  frequency
  counterAssetSymbol
  rewardProgram
  counterPartyCurrency
  counterPartyCurrencyAmount
  counterPartyName
  fxRate
  fees
  reference
  transferType
  optionStrategy
  rejectionReason
  resolvable
  withholdingTaxAmount
  announcementDate
  recordDate
  payableDate
  grossDividendRate
  unifiedStatus
  estimatedCompletionDate
  __typename
}`;

    const allTransactions: WealthsimpleTransaction[] = [];
    let cursor: string | null = null;
    let hasNextPage = true;
    let pageCount = 0;

    // Set endDate to current moment in ISO format
    const endDate = new Date().toISOString();

    while (hasNextPage) {
      pageCount += 1;
      debugLog(`Fetching page ${pageCount} of transactions...`);

      const variables: Record<string, unknown> = {
        first: 50, // Maximum page size
        orderBy: 'OCCURRED_AT_DESC',
        condition: {
          accountIds: [accountId],
          endDate,
        },
      };

      // Add cursor for pagination after first page
      if (cursor) {
        variables.cursor = cursor;
      }

      const response = await makeGraphQLQuery('FetchActivityFeedItems', query, variables);

      if (!response || !response.activityFeedItems) {
        debugLog('No activityFeedItems in response');
        break;
      }

      const { edges, pageInfo } = response.activityFeedItems;

      if (!edges || edges.length === 0) {
        debugLog('No more transactions found');
        break;
      }

      // Process transactions and check dates
      let shouldStopPagination = false;

      for (const edge of edges) {
        const transaction = edge.node;

        // Convert transaction date to local date for comparison
        const transactionDate = formatDate(new Date(transaction.occurredAt));

        // Check if this transaction is older than startDate
        if (transactionDate < startDate) {
          debugLog(`Reached transaction older than startDate: ${transactionDate} < ${startDate}. Stopping pagination.`);
          shouldStopPagination = true;
          break;
        }

        // Add transaction to results
        allTransactions.push(transaction);
      }

      debugLog(`Processed ${edges.length} transactions from page ${pageCount}`);

      // Check if we should continue pagination
      if (shouldStopPagination) {
        break;
      }

      // Update pagination state
      hasNextPage = pageInfo?.hasNextPage || false;
      cursor = pageInfo?.endCursor || null;

      if (!hasNextPage) {
        debugLog('No more pages available');
      }
    }

    debugLog(`Fetched ${allTransactions.length} transactions across ${pageCount} page(s) for account ${accountId}`);
    return allTransactions;
  } catch (error) {
    debugLog(`Error fetching transactions for account ${accountId}:`, error);
    throw error;
  }
}

// Re-export types and functions from sub-modules for named import consumers

export default {
  checkAuth,
  setupTokenMonitoring,
  makeGraphQLQuery,
  fetchAccounts,
  fetchNamedAccounts,
  fetchAccountBalance,
  fetchAccountBalances,
  fetchTransactions,
  fetchBalanceHistory,
  fetchIdentityPositions,
  fetchAccountCurrentFinancialPositions,
  fetchCreditCardAccountSummary,
  fetchCreditCardActivity,
  fetchFundingIntents,
  fetchFundingIntentStatusSummary,
  fetchInternalTransfer,
  fetchFundsTransfer,
  fetchExtendedOrder,
  fetchActivityByOrdersServiceOrderId,
  fetchCorporateActionChildActivities,
  fetchShortOptionPositionExpiryDetail,
  fetchSecurity,
  fetchAccountsWithBalance,
  fetchSpendTransactions,
  fetchCryptoOrder,
};
