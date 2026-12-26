import type { IntegrationAccountCreateDefaults, IntegrationManifest } from '../types';
import { monarchSubtypeFor } from './source/accounts';
import { WEBULL_BLUE } from './source/injectionPoint';

function createDefaultsFor(subtype: string): IntegrationAccountCreateDefaults {
  return { defaultType: 'brokerage', defaultSubtype: subtype, accountType: 'brokerage' };
}

/** Official Webull bull-horns SVG mark from webull.ca for settings tabs and cards. */
const LOGO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
  '<rect width="64" height="64" rx="12" fill="#003EFC"/>' +
  '<g transform="translate(9.5, 19) scale(1.005)">' +
  '<path fill="#fff" d="M41.78 0c.17 0 .31.09.39.22 1.66 2.45 2.6 5.24 2.6 8.21C44.77 18.13 34.75 26 22.38 26S0 18.13 0 8.43c0-2.96.94-5.76 2.59-8.21.08-.13.23-.22.39-.22.25 0 .45.2.45.45 0 .03 0 .05-.01.08l-.01.02c-.04.31-.06.63-.06.94 0 6.49 7.86 11.08 19.03 11.08s19.03-4.59 19.03-11.08c0-.32-.02-.63-.06-.94a.45.45 0 0 1-.01-.11c0-.25.2-.45.45-.45z"/>' +
  '</g></svg>';

const manifest: IntegrationManifest = {
  id: 'webull',
  displayName: 'Webull Canada',
  shortName: 'Webull',
  faviconDomain: 'webull.ca',
  matchDomains: ['www.webull.ca'],
  matchUrls: ['https://www.webull.ca/*'],
  storageKeys: {
    accountsList: 'webull_accounts_list',
    config: 'webull_config',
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
    hasBalanceReconstruction: true,
    hasCategorization: false,
  },
  categoryConfig: null,
  accountKeyName: 'webullAccount',
  settings: [
    { key: 'storeTransactionDetailsInNotes', default: false },
    { key: 'transactionRetentionDays', default: 91 },
    { key: 'transactionRetentionCount', default: 1000 },
    // Asset account: the shared balance upload negates by default.
    { key: 'invertBalance', default: true },
  ],
  accountCreateDefaults: createDefaultsFor('brokerage'),
  accountDefaultsForAccount(account) {
    const customerType = String(
      account?.customerType ?? (account?.raw as Record<string, unknown> | undefined)?.customerType ?? '',
    );
    return {
      accountCreateDefaults: createDefaultsFor(monarchSubtypeFor(customerType)),
      settings: { invertBalance: true },
    };
  },
  brandColor: WEBULL_BLUE,
  logoCloudinaryId: 'production/account_logos/7f697890-7cb5-4294-9354-faf58db54b69/lqcgp2mahjqm3hsybzur',
  logoUrl: `data:image/svg+xml,${encodeURIComponent(LOGO_SVG)}`,
  uiExtensions: {
    showTokenExpiry: false,
    showTestingSection: false,
  },
};

export default manifest;
