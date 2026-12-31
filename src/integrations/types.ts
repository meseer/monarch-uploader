/**
 * Integration Module Type Definitions
 *
 * Native TypeScript interfaces defining the standard contract that every
 * integration module must implement. These types are the contract between
 * integration modules and the core orchestrator.
 *
 * Integration modules are self-contained API libraries for financial
 * institutions. They are Tampermonkey-agnostic — all platform-specific
 * capabilities (HTTP requests, storage) are injected via adapters.
 *
 * @module integrations/types
 */

// ============================================================
// ADAPTER INTERFACES (re-exported from canonical core locations)
// ============================================================

import type { HttpClient } from '../core/httpClient';
import type { StorageAdapter } from '../core/storageAdapter';
import type { AccountSource, SourceRows } from './accountSource';
import type { BankFactsReader } from '../services/fistfulUploads/bankFacts';

export type { HttpClient };
export type { StorageAdapter };

// ============================================================
// MANIFEST
// ============================================================

/**
 * Declares everything the core needs to know about an integration
 * without instantiating any of its components.
 */
export interface IntegrationManifest {
  /** Unique integration identifier (e.g., 'wealthsimple') */
  id: string;
  /** Human-readable name (e.g., 'Wealthsimple') */
  displayName: string;
  /**
   * Optional short name for the narrow connection-status lines ("iA: Connected"),
   * used instead of `displayName` when that is long.
   */
  shortName?: string;
  /** Domain for Google Favicon API (e.g., 'wealthsimple.com') */
  faviconDomain: string;
  /**
   * Optional high-resolution logo for the settings UI. Used instead of the
   * Google favicon when the site's own favicon is tiny and blurry.
   */
  logoUrl?: string;

  /** Hostname fragments for site detection (e.g., ['wealthsimple.com']) */
  matchDomains: string[];
  /** Full @match patterns for userscript metadata */
  matchUrls: string[];

  /** Storage key configuration */
  storageKeys: IntegrationStorageKeys;
  /** Schema for the consolidated config object */
  configSchema: IntegrationConfigSchema;

  /** Feature flags */
  capabilities: IntegrationCapabilities;
  /** What differs from `capabilities` for one account, when account types support different things */
  capabilitiesForAccount?: (account: Record<string, unknown>) => Partial<IntegrationCapabilities>;
  /** Category mapping configuration (null if no categorization) */
  categoryConfig: IntegrationCategoryConfig | null;

  /** Prefix for generated pending transaction IDs. Required if hasDeduplication + pending support. */
  txIdPrefix?: string | null;

  /** Key name for source account in consolidated storage (e.g., 'wealthsimpleAccount') */
  accountKeyName: string;
  /** What kind of account it is, shown next to its ID while syncing */
  accountTypeLabel?: (account: Record<string, unknown>) => string;
  /** Order of accounts in settings, after the ones that are synced; takes source accounts */
  compareAccounts?: (a: Record<string, unknown>, b: Record<string, unknown>) => number;
  /** Per-account settings with defaults */
  settings: IntegrationSettingDefinition[];

  /** Default lookback period in days */
  defaultLookbackDays?: number;

  /** Account creation defaults for new Monarch accounts */
  accountCreateDefaults?: IntegrationAccountCreateDefaults;
  /** Resolve creation defaults and initial settings for mixed account types. */
  accountDefaultsForAccount?: (account: Record<string, unknown>) => IntegrationAccountDefaults;

  /** How accounts are linked to Monarch, beyond the defaults */
  accountMapping?: AccountMappingOptions;

  /** CSS color for brand theming */
  brandColor: string;
  /** Cloudinary public ID for institution logo (null if none) */
  logoCloudinaryId: string | null;

  /** Optional UI extension flags */
  uiExtensions: IntegrationUIExtensions;

  /**
   * What to do with mapped accounts the institution no longer lists as open
   * (see services/common/accountClosure.ts). Without it they are left alone.
   * Requires `getAccountsSummary()` to return every open account or throw.
   */
  accountClosure?: AccountClosurePolicy;
}

export interface AccountMappingOptions {
  /**
   * On every sync, check that the linked Monarch account still exists, ask for
   * another one when it was deleted, and update the stored details of both accounts.
   */
  refresh?: boolean;
  /** Show the account's balance while the user picks or creates its Monarch account */
  showBalance?: boolean;
}

export interface AccountClosurePolicy {
  /**
   * Sync the account once more, so Monarch gets its last transactions, and close
   * it only when that works. Set it when the institution still answers for a
   * closed account; its hooks get `finalSync` and throw `SourceNoDataError`
   * when there is nothing left.
   */
  finalSync: boolean;
  /** Ask which of them are closed. Without it "not listed" must always mean "closed". */
  confirm: boolean;
  /** `offer`: when asking, offer to close the account in Monarch too, with a zero balance */
  closeInMonarch: 'offer' | 'never';
}

export interface IntegrationStorageKeys {
  /** Key for the consolidated accounts list */
  accountsList: string;
  /** Key for the consolidated config object */
  config: string;
  /** Key for volatile/regenerable cache data (optional) */
  cache?: string | null;
}

/**
 * Describes the shape of the consolidated config object stored
 * under storageKeys.config.
 */
export interface IntegrationConfigSchema {
  /** List of auth-related field names stored in config.auth */
  auth: string[];
  /** List of global setting field names stored in config.settings */
  settings: string[];
  /** Whether config stores category mappings */
  hasCategoryMappings: boolean;
  /** Whether config stores institution-level holdings mappings */
  hasHoldingsMappings: boolean;
}

/** Feature flags indicating what the integration supports. */
export interface IntegrationCapabilities {
  /** Supports transaction upload */
  hasTransactions: boolean;
  /** Needs transaction deduplication */
  hasDeduplication: boolean;
  /** Supports balance history upload */
  hasBalanceHistory: boolean;
  /** Supports credit limit sync */
  hasCreditLimit: boolean;
  /** Supports holdings/positions sync */
  hasHoldings: boolean;
  /** Balance can be reconstructed from transactions */
  hasBalanceReconstruction: boolean;
  /** Supports category mappings (merchant → Monarch category) */
  hasCategorization: boolean;
  /**
   * Transactions carry a cardholder name, enabling Monarch Owner mapping
   * and/or cardholder tagging. Requires an `extractCardholder` sync hook.
   */
  hasCardholders?: boolean;
  /** False when an account has no pending transactions to reconcile (default true) */
  hasPendingTransactions?: boolean;
  /** Why an account has no transactions, shown as a skipped step */
  transactionsUnavailable?: string;
}

export interface IntegrationCategoryConfig {
  /** Label for the source column in category mapping UI */
  sourceLabel: string;
}

/** Defines a per-account setting available for this integration. */
export interface IntegrationSettingDefinition {
  /** Setting key (e.g., 'storeTransactionDetailsInNotes') */
  key: string;
  /** Default value for new accounts */
  default: unknown;
}

/** Defaults used when creating new Monarch accounts for this integration. */
export interface IntegrationAccountCreateDefaults {
  defaultType: string;
  defaultSubtype: string;
  accountType: string;
  /**
   * Only offer "track balance" when creating an investment account. Set it for
   * integrations without holdings so the dialog does not offer the manual
   * "track holdings" account.
   */
  balanceOnlyTracking?: boolean;
}

export interface IntegrationAccountDefaults {
  accountCreateDefaults?: IntegrationAccountCreateDefaults;
  settings?: Record<string, unknown>;
}

/** Optional flags for UI features beyond the standard panel. */
export interface IntegrationUIExtensions {
  /** Show token expiry countdown in status */
  showTokenExpiry?: boolean;
  /** Show dev-mode testing section */
  showTestingSection?: boolean;
  /** Offer a second button that syncs every account again from a chosen date */
  uploadFromDate?: boolean;
  /** Offer a menu next to the upload button that syncs only some accounts */
  accountGroups?: AccountGroup[];
  /** Load the account list before every upload, instead of once per page load */
  refreshAccountsOnUpload?: boolean;
  /** List accounts that are not synced in the progress dialog too */
  showSkippedAccounts?: boolean;
}

/** Accounts the user can sync on their own */
export interface AccountGroup {
  /** kebab-case, used in element IDs */
  id: string;
  label: string;
  description: string;
  includes: (account: Record<string, unknown>) => boolean;
}

// ============================================================
// INJECTION POINT
// ============================================================

/**
 * Configuration for how and where to inject the uploader UI
 * on the institution's website.
 */
export interface IntegrationInjectionPoint {
  /** CSS selectors tried in order to find injection target */
  selectors: InjectionSelector[];
  /** Whether the site is a SPA requiring MutationObserver monitoring */
  isSPA: boolean;
  /** Page modes defining what UI to show based on URL */
  pageModes: PageMode[];
  /** URL patterns indicating valid app pages */
  appPagePatterns: RegExp[];
  /** URL patterns to skip (login, loading screens) */
  skipPatterns: RegExp[];
  /** DOM ID for the injected UI container */
  containerId: string;
  /** Optional custom CSS overrides for the injected UI container */
  containerStyle?: InjectionContainerStyle;
  /**
   * Extra stylesheet, for a look `containerStyle` cannot express. Start every
   * selector with the container ID, and use `!important` to win over the
   * inline styles of the generic components.
   */
  customCss?: string;
  /**
   * Set it when the site renders inside open shadow roots. Selectors then also
   * match inside them, and the UI is put back whenever the site re-renders and
   * drops it (document-level MutationObservers do not see shadow roots).
   */
  shadowDom?: boolean;
  /** Put the UI back whenever the site re-renders and drops it. Implied by `shadowDom`. */
  restoreWhenRemoved?: boolean;
}

/** Look of the injected uploader container; every field is optional. */
export interface InjectionContainerStyle {
  background?: string;
  border?: string;
  borderRadius?: string;
  boxShadow?: string;
  padding?: string;
  margin?: string;
  /** Overrides the default 480px width cap, e.g. `none` for a full-width bar */
  maxWidth?: string;
  /** Overrides the default `100%`, e.g. `auto` for a card that sits in a flex row */
  width?: string;
  /** Overrides the default system font, e.g. to match the host site */
  fontFamily?: string;
  /** Extra left edge, e.g. a colored accent stripe */
  borderLeft?: string;
  /** Upload button color; the default green is used when unset */
  buttonColor?: string;
}

export interface InjectionSelector {
  /** CSS selector to find the target element */
  selector: string;
  /** How to insert relative to the target element */
  insertMethod: InjectionInsertMethod;
  /** Use the matched element's ancestor this many levels up, for sites whose containers have no stable selector */
  ancestorLevels?: number;
  /** Use the last match instead of the first visible one */
  last?: boolean;
}

export type InjectionInsertMethod = 'prepend' | 'append' | 'insertBefore' | 'insertAfter' | 'prependToSecondChild';

export interface PageMode {
  /** Unique mode identifier (e.g., 'single-account', 'all-accounts') */
  id: string;
  /** URL pattern to match for this mode */
  urlPattern: RegExp;
  /** Optional function: (regexMatch) => accountId string */
  extractAccountId?: (match: RegExpMatchArray) => string;
  /** UI type to render: 'single-account' or 'all-accounts' */
  uiType: string;
  /** Label of the upload button on this page */
  uploadLabel?: string;
  /**
   * Optional: narrow the accounts an upload syncs on this page, e.g. to the
   * account a details page shows. Receives the discovered accounts and the
   * current `location.hash || location.pathname`; an empty result fails the
   * upload with a message instead of syncing everything.
   */
  selectAccounts?: (accounts: Record<string, unknown>[], url: string) => Record<string, unknown>[];
  /** Per-page-mode CSS selectors (overrides global selectors) */
  selectors?: InjectionSelector[];
  /** Per-page-mode container style, merged over the global `containerStyle` */
  containerStyle?: InjectionContainerStyle;
  /**
   * `stacked` (default) lays the header, status and button out one under the other.
   * `bar` is a slim full-width strip: title and status on the left, button on the right.
   * `compact` is for narrow cards: title on top, status on the left and button on the right.
   * `inline` is one short row (title, status, button) that sits inside a toolbar or
   * flex row of the page without making it taller; it sizes to its content.
   */
  layout?: 'stacked' | 'bar' | 'compact' | 'inline';
}

// ============================================================
// API CLIENT
// ============================================================

/**
 * Institution API client. All methods return raw institution data —
 * no Monarch-specific transformation happens here.
 *
 * Not all methods are required; presence depends on capabilities.
 */
export interface IntegrationApi {
  /** Fetch all accounts */
  getAccounts(): Promise<Record<string, unknown>[]>;
  /** Fetch current balance for an account */
  getBalance?(accountId: string): Promise<Record<string, unknown>>;
  /** Fetch balance history (accountId, startDate, endDate) */
  getBalanceHistory?(accountId: string, startDate: string, endDate: string): Promise<Record<string, unknown>[]>;
  /** Fetch transactions (accountId, startDate, endDate) */
  getTransactions?(accountId: string, startDate: string, endDate: string): Promise<Record<string, unknown>[]>;
  /** Fetch positions/holdings for an account */
  getPositions?(accountId: string): Promise<Record<string, unknown>[]>;
  /** Fetch credit limit for an account */
  getCreditLimit?(accountId: string): Promise<number | null>;
}

/** Factory function for creating an API client. */
export type CreateApiFunction = (httpClient: HttpClient, storage: StorageAdapter) => IntegrationApi;

// ============================================================
// AUTH HANDLER
// ============================================================

/**
 * Handles credential/token capture and monitoring for the institution.
 */
export interface IntegrationAuth {
  /** Start token/credential monitoring */
  setupMonitoring(): void;
  /** Check current auth status, returns auth info object */
  checkStatus(): Record<string, unknown>;
  /** Get current credentials/token for API calls */
  getCredentials(): Record<string, unknown> | null;
  /** Clear stored credentials */
  clearCredentials(): void;
  /** Interval (ms) for periodic auth checks, or null for event-driven */
  pollingInterval: number | null;
  /**
   * Optional: listen for auth status changes (e.g. credentials captured from
   * the page's requests after the UI was shown). Returns an unsubscribe function.
   */
  onStatusChange?(listener: () => void): () => void;
}

/** Factory function for creating an auth handler. */
export type CreateAuthFunction = (storage: StorageAdapter) => IntegrationAuth;

// ============================================================
// ENRICHMENT FETCHER
// ============================================================

/**
 * Fetches supplementary data for transactions that the basic
 * transaction list doesn't include.
 */
export interface IntegrationEnrichment {
  /**
   * Fetch enrichment data for transactions.
   * Returns: Map keyed by transaction externalCanonicalId.
   */
  fetchEnrichmentData(
    transactions: Record<string, unknown>[],
    options?: {
      onProgress?: (stepName: string, current: number, total: number) => void;
    },
  ): Promise<Map<string, unknown>>;
}

/** Factory function for creating an enrichment fetcher. */
export type CreateEnrichmentFunction = (api: IntegrationApi) => IntegrationEnrichment;

// ============================================================
// MONARCH MAPPER (sink-specific data transformation)
// ============================================================

/**
 * Transforms raw institution data into Monarch-compatible format.
 * Explicitly coupled to Monarch's data model.
 */
export interface IntegrationMonarchMapper {
  /**
   * Apply matching rule to transform a raw transaction.
   * Returns transformed object or null if no rule matches.
   */
  applyTransactionRule(
    rawTransaction: Record<string, unknown>,
    enrichmentMap?: Map<string, unknown>,
  ): Record<string, unknown> | null;

  /**
   * Quick check if a rule exists for a transaction type/subType combination.
   */
  hasRuleForTransaction?(type: string, subType: string): boolean;
}

// ============================================================
// INTEGRATION MODULE (barrel export shape)
// ============================================================

/**
 * The shape of an integration module's barrel export (index.js/ts).
 * This is what `src/integrations/index.js` imports for each integration.
 */
export interface IntegrationModule {
  /** Integration manifest */
  manifest: IntegrationManifest;
  /** Factory for API client */
  createApi: CreateApiFunction;
  /** Factory for auth handler */
  createAuth: CreateAuthFunction;
  /** Factory for enrichment fetcher (optional) */
  createEnrichment?: CreateEnrichmentFunction;
  /** UI injection point config */
  injectionPoint: IntegrationInjectionPoint;
  /** Monarch data mapper (optional) */
  monarchMapper?: IntegrationMonarchMapper;
  /** Sync hooks for the generic syncOrchestrator (optional) */
  syncHooks?: SyncHooks;
  /** Loads an account once for all sinks (ADR-021). Integrations without one load through `syncHooks`. */
  source?: AccountSource;
}

// ============================================================
// SYNC HOOKS (orchestrator contract)
// ============================================================

/** Progress callbacks passed to sync hooks. */
export interface SyncCallbacks {
  onProgress: (message: string) => void;
  /** Aborted when the user cancels the sync; long fetches should then throw `Error('Cancelled')` */
  signal?: AbortSignal;
  /**
   * The account is closed and this is its last sync. Return what is left, or
   * throw `SourceNoDataError` when the institution has nothing for it.
   */
  finalSync?: boolean;
}

export interface DetailsCallbacks extends SyncCallbacks {
  /** `AccountData.readDetails`, for sources that have it */
  readDetails: (what: unknown) => Promise<unknown>;
}

export type PrepareRowsContext = DetailsCallbacks;

/**
 * Minimal set of institution-specific hooks that the generic
 * syncOrchestrator calls during the sync workflow.
 *
 * Everything generic (CSV generation, filename, balance sign,
 * dedup filtering, reconciliation algorithm, upload) stays in
 * the orchestrator or common services. Only truly institution-
 * specific logic is exposed as hooks.
 */
export interface SyncHooks {
  // Required hooks
  /** Fetch raw transactions from institution API. Left out when the integration has a `source`. */
  fetchTransactions?: FetchTransactionsHook;
  /** Normalize raw transactions into orchestrator-compatible shape */
  processTransactions: ProcessTransactionsHook;
  /** Extract dedup reference ID from a settled transaction */
  getSettledRefId: GetSettledRefIdHook;
  /** Extract dedup reference ID from a pending transaction */
  getPendingRefId: GetPendingRefIdHook;
  /** Resolve Monarch categories for transactions */
  resolveCategories: ResolveCategoriesHook;
  /** Build notes string for a transaction CSV row */
  buildTransactionNotes: BuildTransactionNotesHook;

  // Optional hooks (capability-dependent)
  /** Add what only Monarch needs to the rows of the `source`, such as which of them it has already */
  prepareRows?: (rows: SourceRows, accountId: string, context: PrepareRowsContext) => Promise<SourceRows>;
  /** Stable fields for pending transaction ID hashing */
  getPendingIdFields?: GetPendingIdFieldsHook;
  /** Extract cardholder identity from a raw transaction (requires hasCardholders) */
  extractCardholder?: ExtractCardholderHook;
  /** Get Monarch-normalized settled amount from a raw institution transaction */
  getSettledAmount?: (settledTx: Record<string, unknown>) => number;
  /** Rewrite a Monarch row's notes when its pending transaction settles */
  buildSettledNotes?: BuildSettledNotesHook;
  /** Build balance history for first-sync reconstruction */
  buildBalanceHistory?: BuildBalanceHistoryHook;
  /** Load balance history the institution has to be asked for separately */
  fetchBalanceHistory?: FetchBalanceHistoryHook;
  /** Balance history of an account that the `source` has none for, from its rows */
  rebuildBalances?: RebuildBalancesHook;
  /** Remember something about the balances Monarch just accepted */
  onBalanceUploaded?: OnBalanceUploadedHook;
  /** Load details of new transactions only, after the ones already uploaded are left out */
  enrichTransactions?: EnrichTransactionsHook;
  /** Whether an ID was uploaded, when the institution changes IDs. Default: an exact match */
  isUploadedId?: (uploadedIds: Set<string>, id: string) => boolean;
  /** Settle or delete Monarch's pending transactions, when matching them by a hash does not work */
  reconcilePending?: ReconcilePendingHook;
  isAccountClosed?: IsAccountClosedHook;
  /** Suggest a default start date for first sync */
  suggestStartDate?: SuggestStartDateHook;
  /** Build the institution-specific account storage shape */
  buildAccountEntry?: BuildAccountEntryHook;
  /**
   * Fetch the account's positions for the holdings step (requires
   * `capabilities.hasHoldings` and `holdingsHooks`).
   */
  fetchPositions?: FetchPositionsHook;
  /** Make the positions of the `source` those for `holdingsHooks`. Without it they are used as they are. */
  preparePositions?: (positions: unknown) => Record<string, unknown>[] | PartialPositions;
  /** Position extraction and security mapping for the holdings step */
  holdingsHooks?: HoldingsSyncHooks;
  /** What the institution says, for Fistful. Left out when the integration has a `source`. */
  bankFacts?: BankFactsReader | null;
}

/**
 * Fetch the raw positions of one account, cash included when the integration
 * represents cash as holdings. Called once per sync, after transactions.
 *
 * Return a `PartialPositions` when only some of them could be loaded.
 */
export type FetchPositionsHook = (
  api: IntegrationApi,
  accountId: string,
) => Promise<Record<string, unknown>[] | PartialPositions>;

/** Positions that may not be all of them: holdings missing here are kept in Monarch. */
export interface PartialPositions {
  positions: Record<string, unknown>[];
  /** What could not be loaded; reported on the step after the rest is synced */
  error?: string;
}

/**
 * Load details for new transactions and finish them, categories included.
 *
 * Gets the output of `processTransactions` without what was uploaded before, so
 * each detail is requested once. Return them in the same order, with the fields
 * `processTransactions` documents, and without any that should not be uploaded.
 */
export type EnrichTransactionsHook = (
  api: IntegrationApi,
  accountId: string,
  transactions: Record<string, unknown>[],
  callbacks: DetailsCallbacks,
) => Promise<Record<string, unknown>[]>;

/**
 * Compare Monarch's pending transactions with the institution's.
 *
 * It must not delete anything unless the fetched transactions prove that it is
 * gone. `settledRefIds` are saved as uploaded, so the settled versions are not
 * uploaded again. It also runs when the account leaves pending transactions out.
 */
export type ReconcilePendingHook = (params: {
  accountId: string;
  pendingTag: { id: string; name: string };
  monarchPendingTransactions: Record<string, unknown>[];
  /** `metadata` of the rows */
  metadata: Record<string, unknown>;
  readDetails: DetailsCallbacks['readDetails'];
}) => Promise<PendingReconciliationResult>;

export interface PendingReconciliationResult {
  success: boolean;
  settled: number;
  cancelled: number;
  failed: number;
  error: string | null;
  settledRefIds: string[];
  /** The institution's data could not be trusted, so nothing was changed */
  sourceUnavailable?: boolean;
}

/** Balances come back oldest first and in the source's own sign, ending with today's. */
export type RebuildBalancesHook = (params: {
  accountId: string;
  fromDate: string;
  currentBalance: number;
  /** The rows since any day, also one from before the sync started to load */
  readRows: (from: string) => Promise<SourceRows>;
}) => Promise<Array<{ date: string; amount: number }>>;

/** `balances` are the uploaded ones, oldest first and in the source's own sign. */
export type OnBalanceUploadedHook = (params: {
  accountId: string;
  balances: Array<{ date: string; amount: number }>;
  firstSync: boolean;
}) => void;

/**
 * Fetch raw transactions from the institution API.
 *
 * Returned `settled` and `pending` arrays MUST be ordered **oldest-first**.
 * Institution APIs commonly return newest-first, in which case the hook is
 * responsible for reversing before returning. The orchestrator relies on this
 * ordering when appending dedup references to the oldest-first
 * `uploadedTransactions` store, and it also determines uploaded CSV row order.
 *
 * `sourceDataComplete` reports whether the returned arrays cover the whole
 * requested range. A hook that degrades gracefully on a partial failure (dropping
 * a statement or a paging chunk rather than throwing) MUST return `false`, because
 * pending reconciliation reads "absent from the feed" as "cancelled at source" and
 * deletes the Monarch row. Omit it when the fetch is all-or-nothing.
 *
 * `invalid` lists source transactions the hook could not validate. They are left
 * out of `settled`/`pending`, are never marked as uploaded, are reported in the
 * progress dialog, and hold `lastSyncDate` back so the next sync fetches them
 * again. Returning any also marks the feed incomplete for pending reconciliation.
 */
export type FetchTransactionsHook = (
  api: IntegrationApi,
  accountId: string,
  fromDate: string,
  callbacks: SyncCallbacks,
) => Promise<{
  settled: unknown[];
  pending: unknown[];
  metadata: Record<string, unknown>;
  sourceDataComplete?: boolean;
  invalid?: InvalidSourceTransaction[];
}>;

/**
 * A source transaction that failed validation and was skipped for this sync.
 * Must not contain credentials or account identifiers.
 */
export interface InvalidSourceTransaction {
  /** Source transaction ID, when one could be read */
  id?: string;
  /** Posted date (`YYYY-MM-DD`) when it could be read; holds back `lastSyncDate` */
  date?: string;
  /** Merchant or description, for display in the progress dialog only */
  description?: string;
  /** Amount as reported by the source, when it could be read */
  amount?: number;
  /** Plain-language validation failures */
  reasons: string[];
}

/**
 * Process raw transactions into a normalized shape for the orchestrator.
 *
 * Each returned transaction MUST have these fields:
 *   { date, merchant, originalStatement, amount, referenceNumber,
 *     isPending, pendingId, autoCategory }
 */
export type ProcessTransactionsHook = (
  settled: unknown[],
  pending: unknown[],
  options: { includePending: boolean },
) => { settled: unknown[]; pending: unknown[] };

/**
 * Extract the dedup reference ID from a settled transaction.
 *
 * Called with two shapes: processed transactions (from `processTransactions`)
 * when filtering uploads, and raw transactions (as returned by
 * `fetchTransactions`, with the matched pending ID attached as `txHashId`) by
 * pending reconciliation, which stores the result after settling a Monarch row
 * in place. It must return the same ID for both; an
 * empty result there leaves the settled transaction to be uploaded again as a
 * duplicate.
 */
export type GetSettledRefIdHook = (tx: Record<string, unknown>) => string;

/** Extract the dedup reference ID from a pending transaction. */
export type GetPendingRefIdHook = (tx: Record<string, unknown>) => string;

/** Resolve Monarch categories for transactions. */
export type ResolveCategoriesHook = (transactions: unknown[], accountId: string) => Promise<unknown[]>;

/** Build the notes string for a single transaction's CSV row. */
export type BuildTransactionNotesHook = (
  tx: Record<string, unknown>,
  options: { storeTransactionDetailsInNotes: boolean },
) => string;

/**
 * Get the set of stable field values to hash for pending transaction ID generation.
 *
 * Called with raw pending AND raw settled transactions: the values must be the
 * same for the pending and settled versions of one purchase, whatever each
 * stage changes (IDs, amount, how dates and time zones are written). The inputs
 * are frozen once released, because the hash is stored in Monarch notes.
 */
export type GetPendingIdFieldsHook = (tx: Record<string, unknown>) => string[];

/**
 * Rewrite the notes of a Monarch row whose pending transaction has settled,
 * e.g. to replace a pending placeholder with the settled exchange rate.
 *
 * @param settledTx - The raw settled transaction
 * @param notes - The row's notes, with the transaction ID already removed (or
 *   kept, when another marker tag still needs it)
 * @returns The notes to save
 */
export type BuildSettledNotesHook = (settledTx: Record<string, unknown>, notes: string) => string;

/**
 * Cardholder identity extracted from a single raw institution transaction.
 *
 * `name` is the raw institution-reported name (typically uppercase, e.g.
 * "JANE DOE") and is used as the stable storage key for the
 * cardholder → Monarch member mapping. Do not normalize it here.
 */
export interface CardholderInfo {
  /** Raw cardholder name as reported by the institution */
  name: string;
  /** Last 4 digits of the card, if available (display/disambiguation only) */
  cardLast4?: string | null;
}

/**
 * Extract cardholder identity from a raw institution transaction.
 * Returns null when the transaction has no associated cardholder
 * (e.g. payments, credits, account-level adjustments).
 */
export type ExtractCardholderHook = (tx: Record<string, unknown>) => CardholderInfo | null;

/**
 * Build balance history from statement/transaction data for first-sync reconstruction.
 *
 * Returning null on a later sync (not the first) uploads today's balance
 * instead. On the first sync, an empty result skips the balance upload.
 */
export type BuildBalanceHistoryHook = (params: {
  currentBalance: number;
  metadata: Record<string, unknown>;
  fromDate: string;
  invertBalance: boolean;
  /** True on the first sync of the account */
  firstSync?: boolean;
  /**
   * The balance uploaded by the previous sync, in the source's own sign (not
   * adjusted by `invertBalance`). Null on the first sync, and when the previous
   * sync did not record its date (accounts synced by older versions).
   */
  previousBalance?: { date: string; amount: number } | null;
  /** Today as `YYYY-MM-DD`; defaults to the local date. Injectable for tests. */
  today?: string;
}) => Array<{ date: string; amount: number }> | null;

/**
 * Load the balances from `fromDate` until today, oldest first, in the source's
 * own sign. The last one is taken as the current balance.
 *
 * Runs in the balance step, so its progress is shown there. Use it instead of
 * `buildBalanceHistory` when the history takes requests of its own. It is not
 * called on a first sync without balance history. A failure does not stop
 * transactions, but the next sync covers the same days again.
 */
export type FetchBalanceHistoryHook = (
  api: IntegrationApi,
  accountId: string,
  fromDate: string,
  callbacks: SyncCallbacks,
) => Promise<Array<{ date: string; amount: number }>>;

/** What the dialog about missing accounts says */
export interface MissingAccountsPrompt {
  title: string;
  description: string;
  note?: string;
  /** Closure date to start from, `YYYY-MM-DD` */
  defaultClosedDate: string;
  closedDateHint?: string;
}

/** Whether a listed account is closed, for institutions that keep listing closed accounts. */
export type IsAccountClosedHook = (account: Record<string, unknown>) => boolean;

/**
 * Suggest a start date for the first sync of an account. With `confirmed` the
 * user is not asked, and balance history is uploaded from that date.
 */
export type SuggestStartDateHook = (
  api: IntegrationApi,
  accountId: string,
) => Promise<{ date: string; description: string; confirmed?: boolean } | null>;

/** Build the institution-specific portion of the account storage entry. */
export type BuildAccountEntryHook = (account: Record<string, unknown>) => Record<string, unknown>;

// ============================================================
// HOLDINGS SYNC HOOKS (holdings orchestrator contract)
// ============================================================

/**
 * Monarch holdings data structure returned by monarchApi.getHoldings().
 * Used by the generic holdings sync orchestrator.
 */
export interface MonarchHoldingsData {
  aggregateHoldings?: {
    edges?: Array<{
      node: {
        security?: { id?: string };
        holdings?: Array<{
          id: string;
          ticker?: string;
          isManual?: boolean;
        }>;
      };
    }>;
  };
}

/**
 * Result of processing positions for a single account.
 */
export interface HoldingsSyncResult {
  success: boolean;
  positionsProcessed: number;
  positionsSkipped: number;
  holdingsRemoved: number;
  mappingsAutoRepaired: number;
  error: string | null;
}

/**
 * Progress callback interface for holdings sync.
 * Abstracts over different progress dialog implementations
 * used by legacy integrations.
 */
export interface HoldingsSyncProgress {
  updateStatus: (status: string, message: string) => void;
}

/**
 * Institution-specific hooks that the generic holdings sync
 * orchestrator calls during the holdings sync workflow.
 *
 * Follows the same pattern as SyncHooks: the orchestrator owns
 * all generic logic (find holding, validate stored ID, create/update
 * holding, detect deletions, auto-repair mappings). Only truly
 * institution-specific data extraction is exposed as hooks.
 *
 * When WS/QT are migrated to the modular architecture, these hooks
 * move to `sinks/monarch/holdingsHooks.ts`.
 */
export interface HoldingsSyncHooks {
  // ── Required hooks ─────────────────────────────────────────

  /**
   * Extract the storage key for a position.
   * This is the key used in holdingsMappings to store the security→holding mapping.
   * Examples: WS security.id, QT securityUuid/symbolId
   */
  getPositionKey: (position: Record<string, unknown>) => string | undefined;

  /**
   * Extract a display symbol for logging and UI messages.
   * Examples: "AAPL", "CUR:CAD", "BTC-USD"
   */
  getDisplaySymbol: (position: Record<string, unknown>) => string | null;

  /**
   * Extract quantity from a position (absolute value).
   */
  getQuantity: (position: Record<string, unknown>) => number;

  /**
   * Build the update payload for monarchApi.updateHolding().
   * Should include quantity, costBasis, and optionally securityType.
   */
  buildHoldingUpdate: (position: Record<string, unknown>) => Record<string, unknown>;

  /**
   * Resolve the Monarch security ID for a position.
   * Handles existing mappings, auto-mapping (crypto, cash), and user prompts.
   * Returns null if user cancels or mapping cannot be resolved.
   */
  resolveSecurityMapping: (accountId: string, position: Record<string, unknown>) => Promise<string | null>;

  // ── Optional hooks ─────────────────────────────────────────

  /**
   * Extract ticker symbol for auto-repair matching during deletion detection.
   * Used to match Monarch holdings to source positions by ticker when no
   * mapping entry exists. Falls back to getDisplaySymbol if not provided.
   */
  getTickerForAutoRepair?: (position: Record<string, unknown>) => string | null;

  /**
   * Extract the source-side security identifier for auto-repair.
   * When a Monarch holding matches a position by ticker but has no mapping,
   * this provides the key to store in the repaired mapping.
   * If not provided, falls back to getPositionKey.
   */
  getAutoRepairSourceId?: (position: Record<string, unknown>) => string | null;
}
