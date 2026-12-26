import type { IntegrationAccountCreateDefaults, IntegrationManifest } from '../types';
import { monarchSubtypeFor } from './source/accounts';

/** Investment account defaults; the subtype follows the TD account type. */
function createDefaultsFor(subtype: string): IntegrationAccountCreateDefaults {
  return { defaultType: 'brokerage', defaultSubtype: subtype, accountType: 'brokerage' };
}

/** The TD shield from WebBroker's own sprite (`#logo--td`). */
const LOGO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60.38 54"><path fill="#43b02a" d="M0 0h60.38v54H0z"/>' +
  '<path fill="#fff" d="M39.64 42.32H25.58V16.98h7.06v20.85h6.79c4.69 0 6.66-3.25 6.66-11.62s-2.24-10.86-7-10.86H23.6' +
  'v26.97h-6.99V15.35H6.34v-4.5h34.93c8.43 0 12.43 4.36 12.43 15.29 0 14.41-5.98 16.17-14.06 16.17"/></svg>';

const manifest: IntegrationManifest = {
  id: 'tdwebbroker',
  displayName: 'TD Direct Investing',
  shortName: 'TD',
  faviconDomain: 'td.com',
  matchDomains: ['webbroker.td.com'],
  matchUrls: ['https://webbroker.td.com/*'],
  storageKeys: {
    accountsList: 'tdwebbroker_accounts_list',
    config: 'tdwebbroker_config',
    cache: null,
  },
  defaultLookbackDays: 30,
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
    // From the performance chart's balance trend, not from transactions.
    hasBalanceReconstruction: true,
    hasCategorization: false,
  },
  categoryConfig: null,
  // Open orders upload as pending transactions (Stage 8).
  txIdPrefix: 'tdwebbroker-tx',
  accountKeyName: 'tdwebbrokerAccount',
  settings: [
    { key: 'storeTransactionDetailsInNotes', default: false },
    { key: 'transactionRetentionDays', default: 91 },
    { key: 'transactionRetentionCount', default: 1000 },
    { key: 'includePendingTransactions', default: true },
    // Assets: the shared balance upload negates by default.
    { key: 'invertBalance', default: true },
  ],
  accountCreateDefaults: createDefaultsFor('brokerage'),
  accountDefaultsForAccount(account) {
    const typeCode = String(account?.typeCode ?? (account?.raw as Record<string, unknown> | undefined)?.typeCode ?? '');
    return {
      accountCreateDefaults: createDefaultsFor(monarchSubtypeFor(typeCode)),
      settings: { invertBalance: true },
    };
  },
  brandColor: '#038203',
  logoCloudinaryId: 'production/account_logos/7f697890-7cb5-4294-9354-faf58db54b69/paiiraviiuoujsvs9wqs',
  logoUrl: `data:image/svg+xml,${encodeURIComponent(LOGO_SVG)}`,
  uiExtensions: {
    showTokenExpiry: false,
    showTestingSection: false,
  },
};

export default manifest;
