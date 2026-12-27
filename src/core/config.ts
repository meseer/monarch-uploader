/**
 * Configuration constants for the Monarch uploader
 * This file will gradually replace inline constants in the original script
 */

/**
 * Get the Monarch domain
 */
function getMonarchApiDomain(): string {
  return 'monarch.com';
}

// Determine domain once at module load
const monarchDomain = getMonarchApiDomain();

// API Endpoints - dynamically constructed based on detected domain
export const API = {
  MONARCH_GRAPHQL_URL: `https://api.${monarchDomain}/graphql`,
  MONARCH_TRANSACTIONS_UPLOAD_URL: `https://api.${monarchDomain}/statements/upload-async/`,
  MONARCH_BALANCE_UPLOAD_URL: `https://api.${monarchDomain}/account-balance-history/upload/`,
  MONARCH_APP_URL: `https://app.${monarchDomain}`,
  FISTFUL_URL: 'https://fistful.app',
} as const;

// Storage keys
export const STORAGE = {
  // Global settings
  FISTFUL_ENABLED: 'fistful_enabled', // Optional Fistful connection, off by default (ADR-012)
  FISTFUL_DEVICE: 'fistful_device', // Random number for counting devices, and what was last sent with it
  FISTFUL_FIRST_OFFER_DONE: 'fistful_first_offer_done', // The offer that the first sync waits for was answered
  FISTFUL_SETUP_OFFER_DONE: 'fistful_setup_offer_done', // The user answered whether to save the setup to Fistful
  FISTFUL_SETUP_ONLY: 'fistful_setup_only', // Whose setup this browser uses without storing any of it. Only there once the user removed it
  FISTFUL_SETUP_KEY: 'fistful_setup_key', // Opens the copy of the setup on Fistful, for the pages of every institution. Gone after signing out
  FISTFUL_UPLOADS: 'fistful_uploads', // What transactions for Fistful are locked with. Part of the setup, and only there when sending them is on
  FISTFUL_SETUP_PROOF: 'fistful_setup_proof', // Since when, and on how many days, the copy on Fistful was the same after a sync
  FISTFUL_SETUP_COPY: 'fistful_setup_copy', // What this browser's setup and its copy on Fistful agreed on last. Only there when it is on
  SYNC_SHARING_OFF: 'sync_sharing_off', // The user does not want to share how syncs went
  // Experimental: override the columnMapping key used for the Owner CSV column.
  // Set to '' to omit the Owner column from the mapping entirely.
  MONARCH_CSV_OWNER_KEY: 'monarch_csv_owner_key',
  // Kill-switch for native Monarch transaction-ID matching: overrides the
  // columnMapping key used for the Id CSV column. Set to '' to stop sending the
  // Id column entirely without needing a rebuild.
  MONARCH_CSV_ID_KEY: 'monarch_csv_id_key',
  MONARCH_CSRF_TOKEN: 'monarch_csrf_token',
  MONARCH_SESSION_EXPIRES_AT: 'monarch_session_expires_at',
  // Account lists with enhanced properties (skip flags, etc.)
  ROGERSBANK_ACCOUNTS_LIST: 'rogersbank_accounts_list',
  // Consolidated per-integration config (settings, category mappings, holdings mappings).
  // Never credentials: an `auth` section left by older versions is deleted at startup (ADR-010).
  WEALTHSIMPLE_CONFIG: 'wealthsimple_config',
  ROGERSBANK_CONFIG: 'rogersbank_config',
  // Rogers Bank specific storage keys
  // Legacy credential keys: never written any more (credentials are held in
  // memory only). Kept so legacyMigration can delete values left by old versions.
  ROGERSBANK_AUTH_TOKEN: 'rogersbank_auth_token',
  ROGERSBANK_ACCOUNT_ID: 'rogersbank_account_id',
  ROGERSBANK_CUSTOMER_ID: 'rogersbank_customer_id',
  ROGERSBANK_ACCOUNT_ID_ENCODED: 'rogersbank_account_id_encoded',
  ROGERSBANK_CUSTOMER_ID_ENCODED: 'rogersbank_customer_id_encoded',
  ROGERSBANK_DEVICE_ID: 'rogersbank_device_id',
  ROGERSBANK_LAST_UPDATED: 'rogersbank_last_updated',
  ROGERSBANK_LAST_UPLOAD_DATE_PREFIX: 'rogersbank_last_upload_date_',
  ROGERSBANK_ACCOUNT_MAPPING_PREFIX: 'rogersbank_monarch_account_for_',
  ROGERSBANK_UPLOADED_REFS_PREFIX: 'rogersbank_uploaded_refs_', // Store uploaded transaction reference numbers
  ROGERSBANK_CATEGORY_MAPPINGS: 'rogersbank_category_mappings', // Store bank category to Monarch category mappings
  ROGERSBANK_LAST_CREDIT_LIMIT_PREFIX: 'rogersbank_last_credit_limit_', // Store last synced credit limit per account
  ROGERSBANK_BALANCE_CHECKPOINT_PREFIX: 'rogersbank_balance_checkpoint_', // Store balance checkpoint for reconstruction
  // Lookback period storage keys (days to look back from last upload date)
  ROGERSBANK_LOOKBACK_DAYS: 'rogersbank_lookback_days',
} as const;

// Transaction retention defaults (for deduplication storage)
// Used for both legacy per-key storage and consolidated account structures
export const TRANSACTION_RETENTION_DEFAULTS = {
  DAYS: 91, // Keep transactions from last 91 days (must be > default lookback period)
  COUNT: 1000, // Keep last 1000 transactions
} as const;

/**
 * Monarch CSV importer field names, keyed by our CSV column header.
 *
 * The importer receives a `columnMapping` of {monarchFieldName: columnIndex}
 * and reads ONLY the columns named there — an unmapped column is silently
 * ignored rather than rejected. Keys follow Monarch's snake_case convention for
 * its Transaction fields (`dataProviderDescription` → `data_provider_description`,
 * `merchant.name` → `merchant_name`).
 *
 * `Account` is intentionally absent: the target account is already passed
 * explicitly as `accountId` in the parse input, so mapping the column too risks
 * a conflict.
 */
export const MONARCH_CSV_FIELD_KEYS: Record<string, string> = {
  Date: 'date',
  Merchant: 'merchant_name',
  Category: 'category',
  'Original Statement': 'data_provider_description',
  Notes: 'notes',
  Amount: 'amount',
  Tags: 'tags',
  // Owner and Id are resolved separately (via MONARCH_CSV_OWNER_FIELD_KEY and
  // MONARCH_CSV_ID_FIELD_KEY) so their keys can be overridden at runtime.
} as const;

/**
 * `columnMapping` key for the Owner column.
 *
 * Empty because **Monarch's CSV importer has no owner column**. Sending one
 * fails the whole upload:
 *
 *   "Invalid column mapping: 'owned_by_user' is not a valid column.
 *    Valid columns: ['account', 'amount', 'category',
 *    'data_provider_description', 'date', 'id', 'merchant_name', 'notes',
 *    'tags']"
 *
 * Owner is therefore applied after upload by `services/common/ownerSync`.
 * The key remains overridable via `STORAGE.MONARCH_CSV_OWNER_KEY` only so the
 * closed avenue can be re-probed if Monarch ever adds the column.
 */
export const MONARCH_CSV_OWNER_FIELD_KEY = '';

/**
 * `columnMapping` key for the Id column.
 *
 * `id` **is** in Monarch's list of valid columns (see the error quoted above),
 * and its importer supports *"Use transaction IDs to match transactions"* — so
 * sending it lets Monarch correlate a re-uploaded row with the transaction it
 * already holds, natively, instead of us scraping a `{prefix}:{hash}` id out of
 * the notes field.
 *
 * Resolved separately from `MONARCH_CSV_FIELD_KEYS` so it stays overridable via
 * `STORAGE.MONARCH_CSV_ID_KEY`. Setting that key to `''` stops the Id column
 * being mapped at all, which is the kill-switch if native id matching ever
 * misbehaves against real data — no rebuild required.
 */
export const MONARCH_CSV_ID_FIELD_KEY = 'id';

/**
 * Monarch tags used as internal processing markers.
 *
 * These drive follow-up work after a CSV upload and are removed once that work
 * completes. While ANY marker is still present on a transaction, its
 * `{prefix}:{hash}` id is retained in the notes so the transaction can still be
 * located; the step that removes the last marker also strips the id.
 *
 * That invariant is what makes the follow-up passes crash-safe: a transaction
 * whose processing was interrupted keeps both its marker and its id, so a later
 * sync can always find and finish it.
 */
export const MARKER_TAGS = {
  /** Transaction is pending; drives pending reconciliation */
  PENDING: 'Pending',
  /** Transaction still needs its Monarch owner set; drives owner sync */
  PENDING_OWNER_UPDATE: 'pendingOwnerUpdate',
} as const;

/** All marker tag names, for retention checks */
export const ALL_MARKER_TAGS: readonly string[] = Object.values(MARKER_TAGS);

/**
 * Maximum owner updates attempted in a single sync.
 *
 * Owner sync issues one mutation per transaction. A first sync can produce
 * hundreds, so the batch is capped and the remainder deferred to the next sync
 * (the marker tag makes this safe) rather than firing an unbounded burst.
 */
export const OWNER_SYNC_MAX_UPDATES_PER_SYNC = 200;

/**
 * Cardholder → Monarch owner/tag mapping constants.
 *
 * Monarch's CSV importer matches the `Owner` column against household member
 * `users[].name` values. Any unrecognised value is silently reverted to the
 * household default, so `SHARED_OWNER` is safe to emit when a cardholder has
 * no resolved household member.
 */
export const CARDHOLDER = {
  /** Owner value emitted when no household member is resolved */
  SHARED_OWNER: 'Shared',
  /** Owner mapping modes */
  OWNER_MODE: {
    OFF: 'off',
    ON: 'on',
  },
  /** Cardholder tag modes */
  TAG_MODE: {
    OFF: 'off',
    /** Tag only once 2+ distinct cardholders have ever been discovered */
    AUTO: 'auto',
    ALWAYS: 'always',
  },
} as const;

// Account status constants
export const ACCOUNT_STATUS = {
  ACTIVE: 'active', // Account is active and returned by API
  CLOSED: 'closed', // Account is closed (in storage but not in API)
} as const;

// UI settings
export const UI = {
  TOAST_DURATION: 5000, // 5 seconds for toast notifications
  TOKEN_CACHE_DURATION: 5000, // 5 seconds for token cache
  ANIMATION_DURATION: 200, // Duration for UI animations (ms)
} as const;

// Default export with all config values
