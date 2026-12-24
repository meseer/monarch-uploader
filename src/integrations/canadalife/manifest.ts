import type { IntegrationManifest } from '../types';
import { CANADA_LIFE_RED } from './source/injectionPoint';

const manifest: IntegrationManifest = {
  id: 'canadalife',
  displayName: 'Canada Life',
  faviconDomain: 'canadalife.com',
  matchDomains: ['canadalife.com'],
  matchUrls: ['https://my.canadalife.com/*'],
  // Unchanged from before the migration to a module, so existing mappings,
  // uploaded transaction IDs and settings keep working.
  storageKeys: {
    accountsList: 'canadalife_accounts_list',
    config: 'canadalife_config',
    cache: null,
  },
  // The balance of the last synced day may have been read before it was final
  defaultLookbackDays: 1,
  configSchema: {
    auth: [],
    settings: ['lookbackDays'],
    hasCategoryMappings: false,
    hasHoldingsMappings: false,
  },
  capabilities: {
    hasTransactions: true,
    hasDeduplication: true,
    hasBalanceHistory: true,
    hasCreditLimit: false,
    // Private funds Monarch has no securities for
    hasHoldings: false,
    hasBalanceReconstruction: true,
    // Activity types map directly to Buy and Sell
    hasCategorization: false,
  },
  categoryConfig: null,
  // Part of the IDs stored in upload histories and Monarch notes: never change it
  txIdPrefix: 'cl-tx',
  accountKeyName: 'canadalifeAccount',
  settings: [
    { key: 'transactionRetentionDays', default: 91 },
    { key: 'transactionRetentionCount', default: 1000 },
    // Asset account: the shared balance upload negates by default.
    { key: 'invertBalance', default: true },
  ],
  accountCreateDefaults: {
    defaultType: 'brokerage',
    defaultSubtype: 'brokerage',
    accountType: 'brokerage',
    balanceOnlyTracking: true,
  },
  // Also fills in the sign for accounts mapped before the setting existed
  accountDefaultsForAccount: () => ({ settings: { invertBalance: true } }),
  // Canada Life has no data for a plan it no longer lists, so there is no final sync
  accountClosure: { finalSync: false, confirm: true, closeInMonarch: 'offer' },
  brandColor: CANADA_LIFE_RED,
  logoCloudinaryId: 'production/account_logos/7f697890-7cb5-4294-9354-faf58db54b69/pvkztvf863k4btje6tal',
  uiExtensions: {
    showTokenExpiry: false,
    showTestingSection: false,
    uploadFromDate: true,
  },
};

export default manifest;
