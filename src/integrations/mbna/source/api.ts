/**
 * MBNA API Client
 *
 * Tampermonkey-agnostic API client for MBNA. Receives injected httpClient
 * and auth handler. All MBNA API endpoints live under /waw/mbna/.
 *
 * Returns raw MBNA data. Does NOT transform data into Monarch format.
 *
 * @module integrations/mbna/source/api
 */

import type { HttpClient } from '../../../core/httpClient';
import { parseJsonBody } from '../../../core/httpResponse';
import { mapInParallel } from '../../../core/parallel';
import type { MbnaRawTransaction } from './balanceReconstruction';
import type { MbnaCycleTransactions } from './types';

// ── Interfaces ──────────────────────────────────────────────

/** Normalized account summary entry from /accounts/summary */
export interface MbnaAccountSummary {
  accountId: string | null;
  endingIn: string | null;
  cardName: string | null;
  cardNameShort: string | null;
  displayName: string | null;
  primaryCardHolder: boolean;
  raw: Record<string, unknown>;
}

/** Normalized account info from /current-account */
export interface MbnaAccountInfo {
  accountId: string | null;
  endingIn: string | null;
  cardName: string | null;
  displayName: string | null;
  currentBalance: number | null;
  creditAvailable: number | null;
  raw: Record<string, unknown>;
}

/** Balance data from /accounts/{id}/snapshot */
export interface MbnaBalanceData {
  currentBalance: number | null;
  creditAvailable: number | null;
  creditLimit: number | null;
  currency: string;
  raw: Record<string, unknown>;
}

/** Normalized statement data from a specific closing date */
export interface MbnaNormalizedStatement {
  statementBalance: number | null;
  creditLimit: number | null;
  statementClosingDate: string;
  minPaymentDue: number | null;
  minPaymentDueDate: string | null;
  nextStatementClosingDate: string | null;
  transactions: MbnaRawTransaction[];
  raw: Record<string, unknown>;
}

/** Progress callback for multi-statement fetching */
type ProgressCallback = (current: number, total: number, closingDate: string) => void;

/** Options for getTransactions */
interface GetTransactionsOptions {
  onProgress?: ProgressCallback;
}

/** Full transaction result combining current cycle + historical statements */
export interface MbnaTransactionResult {
  currentCycle: MbnaCycleTransactions;
  statements: MbnaStatementSummary[];
  allSettled: MbnaRawTransaction[];
  allPending: MbnaRawTransaction[];
  /**
   * False when the statement list could not be read, so the result covers the
   * current cycle only. Callers must not treat a transaction's absence from an
   * incomplete result as evidence that it no longer exists at MBNA.
   */
  complete: boolean;
}

/** Summary of a fetched statement for the transaction result */
interface MbnaStatementSummary {
  closingDate: string;
  statementBalance: number | null;
  transactions: MbnaRawTransaction[];
  raw: MbnaNormalizedStatement;
}

/** MBNA API client interface */
export interface MbnaApiClient {
  getAccountsSummary(): Promise<MbnaAccountSummary[]>;
  getAccountInfo(): Promise<MbnaAccountInfo>;
  getAccountSnapshot(accountId: string): Promise<Record<string, unknown>>;
  getBalance(accountId: string): Promise<MbnaBalanceData>;
  getClosingDates(accountId: string): Promise<string[]>;
  getStatementByClosingDate(accountId: string, closingDate: string): Promise<MbnaNormalizedStatement>;
  getTransactions(
    accountId: string,
    startDate: string,
    /** From `getAccountSnapshot`, or the `raw` of `getBalance` */
    snapshot: Record<string, unknown>,
    options?: GetTransactionsOptions,
  ): Promise<MbnaTransactionResult>;
}

// ── Constants ───────────────────────────────────────────────

/** MBNA API base URL */
const BASE_URL = 'https://service.mbna.ca/waw/mbna';

/**
 * Standard headers sent with every MBNA API request.
 * Note: No Cookie header needed — GM_xmlhttpRequest automatically
 * includes browser cookies (including HttpOnly) for same-origin requests.
 */
const STANDARD_HEADERS: Record<string, string> = {
  Accept: 'application/json, text/plain, */*',
  Referer: 'https://service.mbna.ca/waw/mbna/index.html',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-origin',
};

// ── Helpers ─────────────────────────────────────────────────

/**
 * Extract English card name from account info response
 * @param data - Raw account info response
 * @returns Card name or null
 */
function extractCardName(data: Record<string, unknown>): string | null {
  const cardSummary = data.cardSummary as Record<string, unknown> | undefined;
  const cardArtInfos = cardSummary?.cardArtInfos;
  if (!Array.isArray(cardArtInfos)) {
    return null;
  }

  const englishCard = cardArtInfos.find((info: Record<string, unknown>) => info.language === 'en');
  return (englishCard?.cardName as string) || null;
}

/**
 * Normalize a single account summary entry from /accounts/summary
 * @param entry - Raw account summary entry
 * @returns Normalized account object
 */
function normalizeAccountSummary(entry: Record<string, unknown>): MbnaAccountSummary {
  const accountId = (entry.accountId as string) || null;
  const endingIn = (entry.endingIn as string) || null;
  const cardName = (entry.cardName as string) || null;
  const cardNameShort = (entry.cardNameShort as string) || null;

  return {
    accountId,
    endingIn,
    cardName,
    cardNameShort,
    displayName: cardName && endingIn ? `${cardName} (${endingIn})` : cardName || null,
    primaryCardHolder: (entry.primaryCardHolder as boolean) ?? false,
    raw: entry,
  };
}

/** Pending and settled transactions of the current billing cycle, from the account snapshot */
export function readCurrentCycle(snapshot: Record<string, unknown>): MbnaCycleTransactions {
  const accountTransactions = snapshot.accountTransactions as Record<string, unknown> | undefined;
  return {
    pending: (accountTransactions?.pendingTransactions || []) as MbnaRawTransaction[],
    settled: (accountTransactions?.recentTransactions || []) as MbnaRawTransaction[],
  };
}

/**
 * Put the current cycle and the statements together, each settled transaction once.
 *
 * @param statements - null when MBNA did not say which there are. The result is
 *   then only the current cycle, and marked as incomplete, so that pending
 *   reconciliation does not take what is missing for cancelled.
 */
function combineTransactions(
  currentCycle: MbnaCycleTransactions,
  statements: MbnaStatementSummary[] | null,
  startDate: string,
): MbnaTransactionResult {
  const allPending = [...currentCycle.pending];
  if (!statements) {
    return { currentCycle, statements: [], allSettled: [...currentCycle.settled], allPending, complete: false };
  }
  const seenRefs = new Set<string>();
  const allSettled = [currentCycle.settled, ...statements.map(({ transactions }) => transactions)]
    .flat()
    .filter(({ referenceNumber }) => {
      if (!referenceNumber || referenceNumber === 'TEMP' || seenRefs.has(referenceNumber)) return false;
      seenRefs.add(referenceNumber);
      return true;
    })
    .filter((tx) => !startDate || (tx.transactionDate || tx.postingDate || '') >= startDate);
  return { currentCycle, statements, allSettled, allPending, complete: true };
}

/** What `getTransactions` would have given for this later start */
export const cutTransactions = (
  { currentCycle, statements, complete }: MbnaTransactionResult,
  startDate: string,
): MbnaTransactionResult =>
  combineTransactions(
    currentCycle,
    complete ? statements.filter(({ closingDate }) => closingDate >= startDate) : null,
    startDate,
  );

// ── Factory ─────────────────────────────────────────────────

/**
 * Create an MBNA API client
 *
 * @param httpClient - Injected HTTP client
 * @param _auth - Auth handler (unused — cookies auto-forwarded)
 * @returns API client instance
 */
export function createApi(httpClient: HttpClient, _auth: unknown): MbnaApiClient {
  /**
   * Make an authenticated GET request to the MBNA API.
   * All MBNA endpoints use the same GET pattern.
   * Cookies (including HttpOnly JSESSIONID) are forwarded automatically
   * by GM_xmlhttpRequest for same-origin requests.
   *
   * @param path - API path relative to /waw/mbna/ (e.g., '/current-account')
   * @returns Parsed JSON response
   * @throws On auth failure, HTTP errors, or parse errors
   */
  async function mbnaGet(path: string): Promise<Record<string, unknown>> {
    const url = `${BASE_URL}${path}`;

    const response = await httpClient.request({
      method: 'GET',
      url,
      headers: {
        ...STANDARD_HEADERS,
      },
    });

    if (response.status === 401 || response.status === 403) {
      throw new Error('MBNA session expired. Please refresh the page and log in again.');
    }

    if (response.status === 404) {
      throw new Error(`MBNA API resource not found: ${path}`);
    }

    if (response.status >= 500) {
      throw new Error('MBNA server error. Please try again later.');
    }

    if (response.status < 200 || response.status >= 300) {
      throw new Error(`MBNA API error: HTTP ${response.status}`);
    }

    return parseJsonBody<Record<string, unknown>>(response.responseText, `MBNA API Error: ${path}`);
  }

  return {
    /**
     * Fetch accounts summary (list of all accounts).
     * GET /waw/mbna/accounts/summary
     */
    async getAccountsSummary(): Promise<MbnaAccountSummary[]> {
      const data = await mbnaGet('/accounts/summary');

      if (!Array.isArray(data)) {
        throw new Error('Unexpected MBNA accounts summary format: expected array');
      }

      return (data as Record<string, unknown>[]).map(normalizeAccountSummary);
    },

    /**
     * Fetch current account info (detailed, single-account view).
     * GET /waw/mbna/current-account
     */
    async getAccountInfo(): Promise<MbnaAccountInfo> {
      const data = await mbnaGet('/current-account');

      const cardName = extractCardName(data);
      const cardSummary = data.cardSummary as Record<string, unknown> | undefined;
      const endingIn = (cardSummary?.endingIn as string) || null;

      return {
        accountId: (data.accountNumber as string) || null,
        endingIn,
        cardName,
        displayName: cardName && endingIn ? `${cardName} (${endingIn})` : cardName || null,
        currentBalance: (cardSummary?.currentBalance as number) ?? null,
        creditAvailable: (cardSummary?.creditAvailable as number) ?? null,
        raw: data,
      };
    },

    /**
     * Fetch account snapshot (balance, credit limit, transactions summary).
     * GET /waw/mbna/accounts/{accountId}/snapshot
     */
    async getAccountSnapshot(accountId: string): Promise<Record<string, unknown>> {
      if (!accountId) {
        throw new Error('Account ID is required');
      }

      return mbnaGet(`/accounts/${accountId}/snapshot`);
    },

    /**
     * Fetch current balance for an account.
     * Delegates to getAccountSnapshot and extracts balance fields.
     */
    async getBalance(accountId: string): Promise<MbnaBalanceData> {
      const data = await this.getAccountSnapshot(accountId);
      const accountBalances = data.accountBalances as Record<string, unknown> | undefined;
      const snapshotBalances = data.accountSnapshotBalances as Record<string, unknown> | undefined;

      return {
        currentBalance: (accountBalances?.currentBalance as number) ?? null,
        creditAvailable: (accountBalances?.creditAvailable as number) ?? null,
        creditLimit: (snapshotBalances?.creditLimit as number) ?? null,
        currency: 'CAD',
        raw: data,
      };
    },

    /**
     * Fetch available statement closing dates for an account.
     * GET /waw/mbna/accounts/statement/{accountId}/closingdatedropdown
     */
    async getClosingDates(accountId: string): Promise<string[]> {
      if (!accountId) {
        throw new Error('Account ID is required');
      }

      const data = await mbnaGet(`/accounts/statement/${accountId}/closingdatedropdown`);

      const closingDateObj = data.closingDate;
      if (!closingDateObj || typeof closingDateObj !== 'object') {
        throw new Error('Unexpected closing dates format: missing closingDate object');
      }

      // Extract date keys, filtering out "mostRecentTransactions"
      return Object.keys(closingDateObj as Record<string, unknown>)
        .filter((key) => key !== 'mostRecentTransactions')
        .filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key))
        .sort((a, b) => b.localeCompare(a)); // Newest first
    },

    /**
     * Fetch statement details for a specific closing date.
     * GET /waw/mbna/accounts/{accountId}/statement/closingdate/{closingDate}
     */
    async getStatementByClosingDate(accountId: string, closingDate: string): Promise<MbnaNormalizedStatement> {
      if (!accountId) {
        throw new Error('Account ID is required');
      }
      if (!closingDate) {
        throw new Error('Closing date is required');
      }

      const data = await mbnaGet(`/accounts/${accountId}/statement/closingdate/${closingDate}`);
      const statement = data.statement as Record<string, unknown> | undefined;

      if (!statement) {
        throw new Error('Unexpected statement format: missing statement object');
      }

      return {
        statementBalance: (statement.statementBalance as number) ?? null,
        creditLimit: (statement.creditLimit as number) ?? null,
        statementClosingDate: (statement.statementClosingDate as string) || closingDate,
        minPaymentDue: (statement.minPaymentDue as number) ?? null,
        minPaymentDueDate: (statement.minPaymentDueDate as string) || null,
        nextStatementClosingDate: (statement.nextStatementClosingDate as string) || null,
        transactions: (statement.accountTransactions || []) as MbnaRawTransaction[],
        raw: data,
      };
    },

    /**
     * Fetch all transactions for an account within a date range: those of the
     * current billing cycle, which come with the snapshot, and those of every
     * statement that closed in the range.
     */
    async getTransactions(
      accountId: string,
      startDate: string,
      snapshot: Record<string, unknown>,
      { onProgress }: GetTransactionsOptions = {},
    ): Promise<MbnaTransactionResult> {
      if (!accountId) {
        throw new Error('Account ID is required');
      }
      const currentCycle = readCurrentCycle(snapshot);

      let closingDates: string[];
      try {
        closingDates = await this.getClosingDates(accountId);
      } catch (_error) {
        return combineTransactions(currentCycle, null, startDate);
      }

      const relevantDates = startDate ? closingDates.filter((date) => date >= startDate) : closingDates;
      const statements = await mapInParallel(
        relevantDates,
        async (closingDate, index): Promise<MbnaStatementSummary> => {
          onProgress?.(index + 1, relevantDates.length, closingDate);
          const statement = await this.getStatementByClosingDate(accountId, closingDate);
          return {
            closingDate,
            statementBalance: statement.statementBalance,
            transactions: statement.transactions,
            raw: statement,
          };
        },
      );
      return combineTransactions(currentCycle, statements, startDate);
    },
  };
}

export default { createApi };
