import type { IntegrationAccountCreateDefaults, IntegrationManifest } from '../types';

/**
 * Group retirement contracts are RRSP-style investment accounts. Monarch calls
 * the type `brokerage` (the Wealthsimple mapper uses the same pair for RRSPs).
 */
const RRSP_DEFAULTS: IntegrationAccountCreateDefaults = {
  defaultType: 'brokerage',
  defaultSubtype: 'rrsp',
  accountType: 'brokerage',
  // There are no holdings here, so don't offer the manual "track holdings" account.
  balanceOnlyTracking: true,
};

/** The "iA" lettermark on white (no elephant, which gets lost at small sizes). */
const LOGO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" fill="#ffffff"/><g transform="translate(56 95.05) scale(3.6664)"><path fill="#003BA9" d="M9.2 26.8h17.6l-9.2 61H0zM9.6 10.8C9.6 4.8 14.5 0 20.4 0s10.8 4.8 10.8 10.8c0 5.9-4.8 10.8-10.8 10.8-5.9-.1-10.8-4.9-10.8-10.8M91 87.8h18.1L86.4 5.4h-16L23 87.8h18.2L53.7 66H85zM62.8 50.4l12.1-21.1 5.8 21.1z"/></g></svg>';
const LOGO_DATA_URL = `data:image/svg+xml,${encodeURIComponent(LOGO_SVG)}`;

const manifest: IntegrationManifest = {
  id: 'ia',
  displayName: 'iA Financial Group',
  // Keeps the status lines short and narrow: "iA: Connected".
  shortName: 'iA',
  faviconDomain: 'ia.ca',
  // `clients.ia.ca` hosts the "My Client Space" home page; the retirement plan
  // itself is served by the plan-administration portal on `iac.secureweb.inalco.com`.
  matchDomains: ['clients.ia.ca', 'iac.secureweb.inalco.com'],
  matchUrls: ['https://clients.ia.ca/*', 'https://iac.secureweb.inalco.com/*'],
  storageKeys: {
    accountsList: 'ia_accounts_list',
    config: 'ia_config',
    cache: null,
  },
  defaultLookbackDays: 30,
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
    hasHoldings: false,
    // Not the market value (the portal has no history), but the contributions
    // and withdrawals on top of the last known balance.
    hasBalanceReconstruction: true,
    hasCategorization: false,
  },
  categoryConfig: null,
  accountKeyName: 'iaAccount',
  settings: [
    { key: 'storeTransactionDetailsInNotes', default: false },
    { key: 'transactionRetentionDays', default: 91 },
    { key: 'transactionRetentionCount', default: 1000 },
    // The shared balance upload negates by default (liability convention).
    // These are assets, so the sign must stay positive.
    { key: 'invertBalance', default: true },
  ],
  accountCreateDefaults: RRSP_DEFAULTS,
  accountDefaultsForAccount() {
    return {
      accountCreateDefaults: RRSP_DEFAULTS,
      settings: { invertBalance: true },
    };
  },
  brandColor: '#064DD9',
  logoCloudinaryId: 'production/account_logos/7f697890-7cb5-4294-9354-faf58db54b69/xx7kzn39o9nu3yvvshqw',
  // The site's own favicon is a tiny 16px .ico, so the settings UI uses the
  // "iA" lettermark, embedded as a vector (crisp at any size, no network).
  logoUrl: LOGO_DATA_URL,
  uiExtensions: {
    showTokenExpiry: false,
    showTestingSection: false,
  },
};

export default manifest;
