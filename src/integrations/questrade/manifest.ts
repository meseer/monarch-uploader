import type { IntegrationManifest } from '../types';
import { QUESTRADE_GREEN } from './source/injectionPoint';

const manifest: IntegrationManifest = {
  id: 'questrade',
  displayName: 'Questrade',
  faviconDomain: 'questrade.com',
  matchDomains: ['questrade.com'],
  matchUrls: ['https://myportal.questrade.com/*'],
  // Unchanged from before the migration to a module, so existing mappings,
  // uploaded transaction IDs and settings keep working.
  storageKeys: {
    accountsList: 'questrade_accounts_list',
    config: 'questrade_config',
    cache: null,
  },
  // Syncs start again from the day of the last one
  defaultLookbackDays: 0,
  configSchema: {
    auth: [],
    settings: ['lookbackDays'],
    hasCategoryMappings: false,
    hasHoldingsMappings: true,
  },
  capabilities: {
    hasTransactions: true,
    hasDeduplication: true,
    hasBalanceHistory: true,
    hasCreditLimit: false,
    hasHoldings: true,
    hasBalanceReconstruction: true,
    // Only order actions (Buy, Sell...) are mapped, on first use; there is no
    // list of bank categories to manage in settings.
    hasCategorization: false,
    hasBankFacts: true,
  },
  categoryConfig: null,
  accountKeyName: 'questradeAccount',
  settings: [
    { key: 'storeTransactionDetailsInNotes', default: false },
    { key: 'transactionRetentionDays', default: 91 },
    { key: 'transactionRetentionCount', default: 1000 },
    { key: 'skipCategorization', default: false },
    // Asset account: the shared balance upload negates by default.
    { key: 'invertBalance', default: true },
  ],
  accountCreateDefaults: {
    defaultType: 'brokerage',
    defaultSubtype: 'brokerage',
    accountType: 'brokerage',
  },
  // Also fills in the sign for accounts mapped before the setting existed
  accountDefaultsForAccount: () => ({ settings: { invertBalance: true } }),
  accountClosure: { finalSync: true, confirm: true, closeInMonarch: 'offer' },
  brandColor: QUESTRADE_GREEN,
  logoCloudinaryId: 'production/account_logos/7f697890-7cb5-4294-9354-faf58db54b69/dyk2dqsh5q8txe76duml',
  uiExtensions: {
    showTokenExpiry: false,
    showTestingSection: false,
  },
};

export default manifest;
