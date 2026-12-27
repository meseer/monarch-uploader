/**
 * Rogers Bank Integration Manifest
 *
 * Storage keys, settings and IDs are the ones the legacy integration used, so
 * existing account mappings, category mappings, dedup history and `rb-tx:`
 * notes carry over unchanged. `invertBalance` has the standard meaning (off:
 * the amount owed is uploaded negative); values saved by the legacy
 * integration, which read it backwards, are converted once at startup
 * (`migrateRogersBankBalanceSign` in services/common/legacyMigration.ts).
 *
 * @module integrations/rogersbank/manifest
 */

import type { IntegrationManifest } from '../types';

const manifest: IntegrationManifest = {
  // ── Identity ──────────────────────────────────────────────
  id: 'rogersbank',
  displayName: 'Rogers Bank',
  faviconDomain: 'rogersbank.com',

  // ── Site matching ─────────────────────────────────────────
  matchDomains: ['selfserve.rogersbank.com'],
  matchUrls: ['https://selfserve.rogersbank.com/*'],

  // ── Storage keys ──────────────────────────────────────────
  storageKeys: {
    accountsList: 'rogersbank_accounts_list',
    config: 'rogersbank_config',
    cache: null,
  },

  // ── Default lookback period ───────────────────────────────
  defaultLookbackDays: 7,

  // ── Config schema ─────────────────────────────────────────
  configSchema: {
    auth: [], // credentials are held in memory only (ADR-010)
    settings: ['lookbackDays'],
    hasCategoryMappings: true,
    hasHoldingsMappings: false,
  },

  // ── Pending transaction ID prefix ─────────────────────────
  txIdPrefix: 'rb-tx',

  // ── Capabilities (feature flags) ─────────────────────────
  capabilities: {
    hasTransactions: true,
    hasDeduplication: true,
    hasBalanceHistory: true,
    hasCreditLimit: true,
    hasHoldings: false, // credit card only
    hasBalanceReconstruction: true,
    hasCategorization: true, // bank category → Monarch category
    hasCardholders: true, // name.nameOnCard on every activity
    hasBankFacts: true,
  },

  // ── Category mapping config ───────────────────────────────
  categoryConfig: {
    sourceLabel: 'Bank Category',
  },

  // ── Per-account settings ──────────────────────────────────
  accountKeyName: 'rogersbankAccount',
  settings: [
    { key: 'storeTransactionDetailsInNotes', default: false },
    { key: 'transactionRetentionDays', default: 91 },
    { key: 'transactionRetentionCount', default: 1000 },
    { key: 'includePendingTransactions', default: true },
    { key: 'invertBalance', default: false },
    { key: 'skipCategorization', default: false },
    { key: 'cardholderOwnerMode', default: 'off' },
    { key: 'cardholderTagMode', default: 'off' },
  ],

  // ── Account creation defaults ─────────────────────────────
  accountCreateDefaults: {
    defaultType: 'credit',
    defaultSubtype: 'credit_card',
    accountType: 'credit',
  },

  // ── Brand theming ─────────────────────────────────────────
  brandColor: '#DA291C', // Rogers red
  logoCloudinaryId: 'production/account_logos/7f697890-7cb5-4294-9354-faf58db54b69/bqobv1ada0bjpyg5gnio',

  // ── UI extensions ─────────────────────────────────────────
  uiExtensions: {
    showTokenExpiry: false,
    showTestingSection: false,
  },
};

export default manifest;
