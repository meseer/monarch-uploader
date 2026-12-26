import type { IntegrationManifest } from '../types';
import {
  ACCOUNT_GROUPS,
  compareAccountTypes,
  getAccountTypeDisplayName,
  getMonarchAccountTypeMapping,
  hasPendingTransactions,
  isInvestmentType,
  isSupportedWealthsimpleAccountType,
} from './accountTypes';

const FALLBACK_MONARCH_TYPE = { type: 'brokerage', subtype: 'brokerage' };

const manifest: IntegrationManifest = {
  id: 'wealthsimple',
  displayName: 'Wealthsimple',
  faviconDomain: 'wealthsimple.com',
  matchDomains: ['wealthsimple.com'],
  matchUrls: ['https://my.wealthsimple.com/*'],
  // Unchanged from before the migration to a module, so existing mappings,
  // uploaded transaction IDs and settings keep working.
  storageKeys: {
    accountsList: 'wealthsimple_accounts_list',
    config: 'wealthsimple_config',
    cache: null,
  },
  defaultLookbackDays: 7,
  configSchema: {
    auth: [], // the token is read from the page's cookie on demand (ADR-010)
    settings: ['lookbackDays'],
    hasCategoryMappings: true,
    hasHoldingsMappings: true,
  },
  capabilities: {
    hasTransactions: true,
    hasDeduplication: true,
    hasBalanceHistory: true,
    hasCreditLimit: true,
    hasHoldings: true,
    hasBalanceReconstruction: true,
    hasCategorization: true,
  },
  capabilitiesForAccount: ({ type }) => {
    const accountType = type as string;
    return {
      hasCreditLimit: accountType === 'CREDIT_CARD',
      hasHoldings: isInvestmentType(accountType),
      hasPendingTransactions: hasPendingTransactions(accountType),
      // An account type the uploader does not know still gets its balance
      ...(isSupportedWealthsimpleAccountType(accountType)
        ? {}
        : {
            hasTransactions: false,
            transactionsUnavailable: `Unsupported account type: ${accountType}`,
          }),
    };
  },
  categoryConfig: { sourceLabel: 'Merchant Name' },
  accountKeyName: 'wealthsimpleAccount',
  settings: [
    { key: 'storeTransactionDetailsInNotes', default: false },
    { key: 'transactionRetentionDays', default: 91 },
    { key: 'transactionRetentionCount', default: 1000 },
    { key: 'stripStoreNumbers', default: true },
    { key: 'includePendingTransactions', default: true },
    { key: 'skipCategorization', default: false },
  ],
  accountDefaultsForAccount: ({ type }) => {
    const monarch = getMonarchAccountTypeMapping(type as string) ?? FALLBACK_MONARCH_TYPE;
    return {
      accountCreateDefaults: {
        defaultType: monarch.type,
        defaultSubtype: monarch.subtype,
        accountType: monarch.type,
      },
      // The source module already gives debts a minus; the shared upload negates by default
      settings: { invertBalance: true },
    };
  },
  accountMapping: { refresh: true, showBalance: true },
  accountTypeLabel: ({ type }) => getAccountTypeDisplayName(type as string),
  compareAccounts: compareAccountTypes,
  uiExtensions: {
    showTokenExpiry: true,
    accountGroups: ACCOUNT_GROUPS,
    // Accounts open and close, and card numbers change, while the site stays open
    refreshAccountsOnUpload: true,
    requireMonarchLogin: true,
    showSkippedAccounts: true,
  },
  brandColor: '#1a1a1a',
  logoCloudinaryId: 'production/account_logos/7f697890-7cb5-4294-9354-faf58db54b69/qpy5muxbdwcuzpq2krap',
};

export default manifest;
