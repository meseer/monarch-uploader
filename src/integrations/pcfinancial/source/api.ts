/**
 * PC Financial REST API client.
 *
 * Communicates with `https://app.pcfinancial.ca/inet/banking/v2.0/accounts/...`
 * using the signed-in session tokens read on demand from `sessionStorage` on
 * `https://secure.pcfinancial.ca`.
 *
 * @module integrations/pcfinancial/source/api
 */

import type { HttpClient, HttpResponse } from '../../../core/httpClient';
import { extractResponseErrorDetail, parseJsonBody } from '../../../core/httpResponse';
import { extendReadCache, readOnce } from '../../../core/readCache';
import { debugLog, formatDate } from '../../../core/utils';
import type { InvalidSourceTransaction } from '../../types';
import { readSessionCredentials } from './auth';
import {
  extractPostedDate,
  isAwaitingSettlement,
  validatePendingTransaction,
  validateTransaction,
} from './transactionValidation';

const BASE_URL = 'https://app.pcfinancial.ca/inet/banking/v2.0/accounts';
const PAGE_SIZE = 20;
const MAX_VERIFIER_ATTEMPTS = 3;
const VERIFIER_RETRY_DELAY_MS = 250;

/**
 * Buffer (in days) subtracted from `fromDate` before stopping descending
 * transaction pagination, because PC Financial orders by `TRANSACTION_DATE`
 * while filtering uses `postedDate`.
 */
export const LATE_POSTING_BUFFER_DAYS = 7;

export type PcFinancialAccountType = 'credit' | 'depository';

export interface PcFinancialAccount extends Record<string, unknown> {
  accountId: string;
  accountType: PcFinancialAccountType;
  accountSubtype: 'credit_card' | 'checking';
  productType: string;
  productCode: string;
  maskedCardNumber?: string;
  endingIn?: string;
  dateOpened?: string;
  displayName: string;
}

export interface PcFinancialAccountDetails {
  accountId: string;
  productType: string;
  productCode?: string;
  maskedCardNumber?: string;
  ledgerAccountNumber?: string;
  currentUserRole?: string;
  dateOpened?: string;
  balance: number;
  currency?: string;
  availableCredit?: number;
  creditLimit?: number | null;
  pendingAmount?: number;
}

interface PcFinancialConfigResponse {
  accountConfigurationList?: Array<{
    accountId?: string;
    pastDueFlag?: boolean;
  }>;
}

interface PcFinancialCardSummary {
  accountId?: string;
  maskedCardNumber?: string;
  productType?: string;
  productCode?: string;
  firstName?: string;
  lastName?: string;
}

interface PcFinancialCardsResponse {
  cards?: PcFinancialCardSummary[];
}

export interface PcFinancialTransaction extends Record<string, unknown> {
  accountId: string;
  transactionId: string;
  postedDate: string;
  transactionTimestamp?: string;
  debitCredit: 'DEBIT' | 'CREDIT';
  currencyCode: string;
  merchantName?: string;
  description?: string;
  merchantCategoryCode?: string;
  merchantCategoryGroupCode?: string;
  merchantCategoryGroupLabel?: string;
  signedFinalAmount: number;
}

/**
 * A pending (authorized, not yet posted) transaction from
 * `/authorized-transactions`, normalized to the posted shape.
 *
 * `transactionId` holds the `authorizationCode`; `transactionTimestamp` and
 * `authorizedTimestamp` hold the authorization time in UTC; `postedDate` holds
 * its UTC date.
 */
export interface PcFinancialPendingTransaction extends PcFinancialTransaction {
  authorizationCode: string;
  authorizedTimestamp: string;
  isPending: true;
}

interface TransactionPage {
  transactions: unknown[];
  pagination: { totalCount: number; freezeMarker?: string };
}

export interface PostedTransactionsResult {
  /** Valid, normalized settled transactions, oldest-first */
  transactions: PcFinancialTransaction[];
  /** Posted but not yet settled transactions, normalized as pending, oldest-first */
  unsettled: PcFinancialPendingTransaction[];
  /** Transactions that failed validation, oldest-first */
  invalid: InvalidSourceTransaction[];
}

export interface PendingTransactionsResult {
  /** Valid, approved pending transactions, oldest-first */
  transactions: PcFinancialPendingTransaction[];
  /** Pending transactions that failed validation, oldest-first */
  invalid: InvalidSourceTransaction[];
}

export interface PcFinancialApiClient {
  getAccounts(): Promise<PcFinancialAccount[]>;
  getAccountsSummary(): Promise<PcFinancialAccount[]>;
  getAccountOpenedDate(accountId: string): Promise<string | null>;
  getBalance(accountId: string): Promise<{ currentBalance: number; currency: string }>;
  getCreditLimit(accountId: string): Promise<number | null>;
  isCreditCard(accountId: string): Promise<boolean>;
  getPostedTransactions(accountId: string, fromDate: string): Promise<PostedTransactionsResult>;
  getPendingTransactions(accountId: string): Promise<PendingTransactionsResult>;
}

/**
 * Compute an ISO date string (`YYYY-MM-DD`) `days` earlier than `isoDate`.
 *
 * @param isoDate - Date in `YYYY-MM-DD` format
 * @param days - Number of days to subtract
 * @returns Earlier date in `YYYY-MM-DD` format
 */
function subtractDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00`);
  date.setDate(date.getDate() - days);
  return formatDate(date);
}

/**
 * Generate a 32-character hex UUID (without hyphens) for PC Financial headers.
 *
 * @returns 32-character lowercase hex string
 */
function generateHexId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

/**
 * Build the required request headers using credentials from `sessionStorage`.
 *
 * @returns Header map for `app.pcfinancial.ca` requests
 */
function buildRequestHeaders(): Record<string, string> {
  const credentials = readSessionCredentials();
  if (!credentials) {
    throw new Error('PC Financial session not found. Please log in to PC Financial and try again.');
  }

  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Toronto';
  return {
    accept: 'application/json',
    authorization: `Bearer ${credentials.accessToken}`,
    'x-pcf-csrf-token': credentials.csrfToken,
    'uservice-correlation-id': credentials.correlationId || generateHexId(),
    'uservice-message-id': generateHexId(),
    'uservice-traceability-id': generateHexId(),
    'x-nonce': crypto.randomUUID(),
    'channel-timezone-name': timezone,
    language: 'en',
    'uservice-api-version': '1',
    'uservice-channel-type': 'DESKTOP_WEB',
  };
}

/**
 * Validate the structure of a posted transactions page. Individual transactions
 * are validated separately (see `validateTransaction`), so one bad transaction
 * does not fail the whole sync.
 *
 * @param value - Parsed JSON response
 * @returns Page with raw transactions
 */
export function parseTransactionPage(value: unknown): TransactionPage {
  const page = value as Partial<TransactionPage>;
  if (
    !page ||
    !Array.isArray(page.transactions) ||
    !Number.isInteger(page.pagination?.totalCount) ||
    (page.pagination?.totalCount ?? -1) < 0
  ) {
    throw new Error('Unexpected PC Financial transaction response: transactions or pagination missing');
  }
  return page as TransactionPage;
}

/**
 * Validate raw transactions (oldest-first) and keep those posted on or after
 * `fromDate`. Invalid transactions without a readable date are always kept so
 * they are reported. Posted records not settled yet are returned separately,
 * as pending transactions, whatever their date: they are recent by nature.
 *
 * @param rawTransactions - Raw transactions, oldest-first
 * @param accountId - Session account ID the transactions were requested for
 * @param fromDate - Earliest posted date to keep (`YYYY-MM-DD`)
 * @returns Settled, unsettled and invalid transactions, oldest-first
 */
export function validateTransactions(
  rawTransactions: unknown[],
  accountId: string,
  fromDate: string,
): PostedTransactionsResult {
  const transactions: PcFinancialTransaction[] = [];
  const unsettled: PcFinancialPendingTransaction[] = [];
  const invalid: InvalidSourceTransaction[] = [];

  for (const raw of rawTransactions) {
    if (isAwaitingSettlement(raw)) {
      const pending = validatePendingTransaction(raw, accountId);
      if (pending.transaction) unsettled.push(pending.transaction);
      else if (pending.invalid) invalid.push(pending.invalid);
      continue;
    }
    const result = validateTransaction(raw, accountId);
    if (result.transaction) {
      if (result.transaction.postedDate >= fromDate) transactions.push(result.transaction);
    } else if (!result.invalid.date || result.invalid.date >= fromDate) {
      invalid.push(result.invalid);
    }
  }
  return { transactions, unsettled, invalid };
}

/**
 * Validate the authorized-transactions response (`{ data: [...] }`, newest
 * first, unpaginated) and return its approved pending transactions,
 * oldest-first. Declined authorizations are dropped.
 *
 * @param value - Parsed JSON response
 * @param accountId - Session account ID the transactions were requested for
 * @returns Valid and invalid pending transactions, oldest-first
 */
export function parsePendingTransactions(value: unknown, accountId: string): PendingTransactionsResult {
  const data = (value as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) {
    throw new Error('Unexpected PC Financial pending transaction response: data missing');
  }

  const transactions: PcFinancialPendingTransaction[] = [];
  const invalid: InvalidSourceTransaction[] = [];
  for (const raw of [...data].reverse()) {
    const result = validatePendingTransaction(raw, accountId);
    if (result.transaction) transactions.push(result.transaction);
    else if (result.invalid) invalid.push(result.invalid);
  }
  const skipped = data.length - transactions.length - invalid.length;
  if (skipped > 0) {
    debugLog(`[PC Financial] Skipped ${skipped} non-approved pending authorization(s)`);
  }
  return { transactions, invalid };
}

/**
 * Extract a trimmed `ledgerAccountNumber` from account details, if present.
 *
 * @param details - Account details payload
 * @returns Trimmed ledger account number or empty string
 */
function extractLedgerAccountNumber(details: PcFinancialAccountDetails): string {
  return typeof details.ledgerAccountNumber === 'string' ? details.ledgerAccountNumber.trim() : '';
}

/**
 * Build a human-readable display name for a PC Financial account.
 *
 * @param details - Account details payload
 * @param card - Optional card summary entry
 * @returns Display name such as `PC Mastercard (5570)` or `PC Money (a53a)`
 */
function buildAccountDisplayName(details: PcFinancialAccountDetails, card?: PcFinancialCardSummary): string {
  const isCredit = details.productType === 'CREDIT-CARD';
  const fallbackId = extractLedgerAccountNumber(details) || details.accountId;
  const suffix = details.maskedCardNumber || card?.maskedCardNumber || fallbackId.slice(-4);
  const label = isCredit ? 'PC Mastercard' : 'PC Money';
  return `${label} (${suffix})`;
}

/**
 * Create the PC Financial API client.
 *
 * @param httpClient - Injected HTTP client adapter
 * @param _storage - Unused storage adapter (kept for factory signature compatibility)
 * @returns PC Financial API client
 */
export function createApi(httpClient: HttpClient, _storage?: unknown): PcFinancialApiClient {
  // The opening date never changes. The balance does, and the account list can
  // be hours old, so nothing else of it is kept.
  const openedDates = new Map<string, string | null>();
  // Maps stable accountId (ledgerAccountNumber) -> ephemeral session accountId (s1d-...)
  const sessionAccountIds = new Map<string, string>();

  function resolveSessionAccountId(accountId: string): string {
    return sessionAccountIds.get(accountId) ?? accountId;
  }

  async function requestJson<T>(path: string, label: string): Promise<T> {
    let response: HttpResponse | null = null;

    for (let attempt = 1; attempt <= MAX_VERIFIER_ATTEMPTS; attempt++) {
      response = await httpClient.request({
        method: 'GET',
        url: `${BASE_URL}${path}`,
        headers: buildRequestHeaders(),
      });

      const isTransientVerifierError = response.status === 400 && response.responseText.includes('invalid_verifier');
      if (!isTransientVerifierError || attempt === MAX_VERIFIER_ATTEMPTS) {
        break;
      }

      debugLog(`[PC Financial] Retrying ${label} after invalid_verifier (attempt ${attempt}/${MAX_VERIFIER_ATTEMPTS})`);
      await new Promise((resolve) => {
        setTimeout(resolve, VERIFIER_RETRY_DELAY_MS);
      });
    }

    if (!response) {
      throw new Error(`PC Financial API Error: ${label} did not return a response`);
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error('PC Financial session expired. Please refresh the page and log in again.');
    }
    if (response.status < 200 || response.status >= 300) {
      const detail = extractResponseErrorDetail(response.responseText);
      throw new Error(`PC Financial ${label} request failed: HTTP ${response.status}${detail ? ` — ${detail}` : ''}`);
    }

    return parseJsonBody<T>(response.responseText, `PC Financial API Error: ${label}`);
  }

  async function fetchAccountDetails(accountId: string): Promise<PcFinancialAccountDetails> {
    const data = await requestJson<Partial<PcFinancialAccountDetails>>(
      `/${encodeURIComponent(accountId)}/details`,
      'AccountDetails',
    );

    if (
      !data ||
      data.accountId !== accountId ||
      typeof data.productType !== 'string' ||
      typeof data.balance !== 'number' ||
      !Number.isFinite(data.balance)
    ) {
      throw new Error('Unexpected PC Financial account details response');
    }

    const details = data as PcFinancialAccountDetails;
    openedDates.set(
      accountId,
      details.dateOpened && /^\d{4}-\d{2}-\d{2}$/.test(details.dateOpened) ? details.dateOpened : null,
    );
    return details;
  }

  /** Current details, which hold both the balance and the credit limit; loaded once per sync. */
  function readCurrentDetails(accountId: string): Promise<PcFinancialAccountDetails> {
    const sessionAccountId = resolveSessionAccountId(accountId);
    return readOnce(`pcfinancial-details:${sessionAccountId}`, () => fetchAccountDetails(sessionAccountId));
  }

  async function getPage(
    accountId: string,
    offset: number,
    limit: number,
    freezeMarker?: string,
  ): Promise<TransactionPage> {
    const query = new URLSearchParams({
      offset: String(offset),
      limit: String(limit),
      sortField: 'TRANSACTION_DATE',
      orderDirection: 'DESCENDING',
    });
    if (freezeMarker) query.set('freezeMarker', freezeMarker);

    const data = await requestJson<unknown>(
      `/${encodeURIComponent(accountId)}/posted-transactions?${query}`,
      'PostedTransactions',
    );
    return parseTransactionPage(data);
  }

  async function getAccounts(): Promise<PcFinancialAccount[]> {
    const config = await requestJson<PcFinancialConfigResponse>('/config', 'AccountsConfig');
    const configuredIds = (config?.accountConfigurationList || [])
      .map((entry) => entry.accountId)
      .filter((id): id is string => Boolean(id));

    let cardsByAccountId = new Map<string, PcFinancialCardSummary>();
    try {
      const cardsData = await requestJson<PcFinancialCardsResponse>('/cards', 'AccountCards');
      cardsByAccountId = new Map(
        (cardsData?.cards || [])
          .filter((card): card is PcFinancialCardSummary & { accountId: string } => Boolean(card.accountId))
          .map((card) => [card.accountId, card]),
      );
    } catch (error) {
      debugLog('[PC Financial] Could not fetch /accounts/cards, continuing with /details:', (error as Error).message);
    }

    const allAccountIds = [...new Set([...configuredIds, ...cardsByAccountId.keys()])];
    openedDates.clear();
    sessionAccountIds.clear();

    const accounts: PcFinancialAccount[] = [];
    for (const sessionAccountId of allAccountIds) {
      const details = await fetchAccountDetails(sessionAccountId);
      const card = cardsByAccountId.get(sessionAccountId);
      const dateOpened = openedDates.get(sessionAccountId);
      const isCredit = details.productType === 'CREDIT-CARD';
      const maskedCardNumber = details.maskedCardNumber || card?.maskedCardNumber;
      const ledgerAccountNumber = extractLedgerAccountNumber(details);
      const stableAccountId = ledgerAccountNumber || sessionAccountId;
      if (!ledgerAccountNumber) {
        debugLog(
          `[PC Financial] Account ${sessionAccountId} missing ledgerAccountNumber; falling back to session accountId`,
        );
      }
      sessionAccountIds.set(stableAccountId, sessionAccountId);

      accounts.push({
        accountId: stableAccountId,
        accountType: isCredit ? 'credit' : 'depository',
        accountSubtype: isCredit ? 'credit_card' : 'checking',
        productType: details.productType,
        productCode: details.productCode || card?.productCode || '',
        ...(maskedCardNumber ? { maskedCardNumber, endingIn: maskedCardNumber } : {}),
        ...(dateOpened ? { dateOpened } : {}),
        displayName: buildAccountDisplayName(details, card),
      });
    }

    return accounts;
  }

  return {
    getAccounts,
    getAccountsSummary: getAccounts,

    async getAccountOpenedDate(accountId: string): Promise<string | null> {
      const sessionAccountId = resolveSessionAccountId(accountId);
      if (!openedDates.has(sessionAccountId)) await readCurrentDetails(accountId);
      return openedDates.get(sessionAccountId) ?? null;
    },

    async getBalance(accountId: string): Promise<{ currentBalance: number; currency: string }> {
      const details = await readCurrentDetails(accountId);
      return {
        currentBalance: details.balance,
        currency: details.currency || 'CAD',
      };
    },

    async isCreditCard(accountId: string): Promise<boolean> {
      return (await readCurrentDetails(accountId)).productType === 'CREDIT-CARD';
    },

    async getCreditLimit(accountId: string): Promise<number | null> {
      const details = await readCurrentDetails(accountId);
      if (details.productType !== 'CREDIT-CARD') {
        return null;
      }
      if (typeof details.creditLimit !== 'number' || !Number.isFinite(details.creditLimit)) {
        return null;
      }
      return details.creditLimit;
    },

    async getPostedTransactions(accountId: string, fromDate: string): Promise<PostedTransactionsResult> {
      const sessionAccountId = resolveSessionAccountId(accountId);
      const cutoffDate = subtractDays(fromDate, LATE_POSTING_BUFFER_DAYS);

      const state = await extendReadCache(
        `pcfinancial-posted:${sessionAccountId}`,
        () => ({
          raw: [] as unknown[],
          offset: 0,
          freezeMarker: undefined as string | undefined,
          oldestDate: null as string | null,
          done: false,
        }),
        async (cached) => {
          while (!cached.done && (cached.oldestDate === null || cached.oldestDate >= cutoffDate)) {
            const page = await getPage(sessionAccountId, cached.offset, PAGE_SIZE, cached.freezeMarker);
            const totalCount = page.pagination.totalCount;
            if (page.transactions.length === 0 && cached.offset < totalCount) {
              throw new Error('PC Financial returned an empty page before all transactions were fetched');
            }
            cached.raw.push(...page.transactions);
            cached.freezeMarker = page.pagination.freezeMarker;
            cached.offset += page.transactions.length;

            // An unreadable date never stops pagination early.
            const oldestDate = extractPostedDate(
              (page.transactions.at(-1) as Record<string, unknown> | undefined)?.postedDate,
            );
            if (oldestDate) cached.oldestDate = oldestDate;
            if (cached.offset >= totalCount) cached.done = true;
          }
        },
      );

      return validateTransactions([...state.raw].reverse(), sessionAccountId, fromDate);
    },

    async getPendingTransactions(accountId: string): Promise<PendingTransactionsResult> {
      const sessionAccountId = resolveSessionAccountId(accountId);
      return readOnce(`pcfinancial-pending:${sessionAccountId}`, async () => {
        const data = await requestJson<unknown>(
          `/${encodeURIComponent(sessionAccountId)}/authorized-transactions`,
          'PendingTransactions',
        );
        return parsePendingTransactions(data, sessionAccountId);
      });
    },
  };
}
