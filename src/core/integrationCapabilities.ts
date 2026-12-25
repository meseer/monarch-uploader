/**
 * Integration Capabilities Configuration
 *
 * Defines what each integration supports in terms of features and settings.
 * Used by the settings UI to dynamically render appropriate options.
 */

import { getManifest } from './integrationRegistry';
import type { IntegrationManifest } from '../integrations/types';

/**
 * Integration identifiers
 */
export const INTEGRATIONS = {
  WEALTHSIMPLE: 'wealthsimple',
  ROGERSBANK: 'rogersbank',
  MBNA: 'mbna',
} as const;

/**
 * Available settings keys for per-account configuration
 */
export const ACCOUNT_SETTINGS = {
  STORE_TX_DETAILS_IN_NOTES: 'storeTransactionDetailsInNotes',
  TRANSACTION_RETENTION_DAYS: 'transactionRetentionDays',
  TRANSACTION_RETENTION_COUNT: 'transactionRetentionCount',
  STRIP_STORE_NUMBERS: 'stripStoreNumbers',
  INCLUDE_PENDING_TRANSACTIONS: 'includePendingTransactions',
  INVERT_BALANCE: 'invertBalance',
  SKIP_CATEGORIZATION: 'skipCategorization',
  /** Owner column mapping mode: 'off' | 'on' */
  CARDHOLDER_OWNER_MODE: 'cardholderOwnerMode',
  /** Cardholder tag mode: 'off' | 'auto' | 'always' */
  CARDHOLDER_TAG_MODE: 'cardholderTagMode',
} as const;

/**
 * Capabilities configuration for each integration
 */
interface ResolvedCapabilities {
  id: string;
  displayName: string;
  accountKeyName: string;
  configStorageKey: string | null;
  hasTransactions: boolean;
  hasDeduplication: boolean;
  hasBalanceHistory: boolean;
  hasCreditLimit: boolean;
  hasHoldings: boolean;
  hasBalanceReconstruction: boolean;
  hasCategorization: boolean;
  hasCardholders: boolean;
  categoryMappingsStorageKey: string | null;
  categorySourceLabel: string | null;
  settings: string[];
  settingDefaults: Record<string, unknown>;
}

/**
 * Flatten a manifest into the capabilities and setting defaults the settings UI reads.
 */
function buildCapabilitiesFromManifest(manifest: IntegrationManifest): ResolvedCapabilities {
  const settingKeys = (manifest.settings || []).map((s) => s.key);
  const settingDefaults: Record<string, unknown> = {};
  (manifest.settings || []).forEach((s) => {
    settingDefaults[s.key] = s.default;
  });

  return {
    id: manifest.id,
    displayName: manifest.displayName,
    accountKeyName: manifest.accountKeyName,
    configStorageKey: manifest.storageKeys?.config || null,
    hasTransactions: manifest.capabilities?.hasTransactions || false,
    hasDeduplication: manifest.capabilities?.hasDeduplication || false,
    hasBalanceHistory: manifest.capabilities?.hasBalanceHistory || false,
    hasCreditLimit: manifest.capabilities?.hasCreditLimit || false,
    hasHoldings: manifest.capabilities?.hasHoldings || false,
    hasBalanceReconstruction: manifest.capabilities?.hasBalanceReconstruction || false,
    hasCategorization: manifest.capabilities?.hasCategorization || false,
    hasCardholders: manifest.capabilities?.hasCardholders || false,
    categoryMappingsStorageKey: manifest.capabilities?.hasCategorization
      ? (manifest.storageKeys?.config || null) : null,
    categorySourceLabel: manifest.categoryConfig?.sourceLabel || null,
    settings: settingKeys,
    settingDefaults,
  };
}

/** Get the capabilities of a registered integration. */
export function getCapabilities(integrationId: string): ResolvedCapabilities | null {
  const manifest = getManifest(integrationId);
  return manifest ? buildCapabilitiesFromManifest(manifest) : null;
}

/**
 * Check if an integration supports a specific capability
 */
export function hasCapability(integrationId: string, capability: string): boolean {
  const capabilities = getCapabilities(integrationId);
  return capabilities ? Boolean((capabilities as unknown as Record<string, unknown>)[capability]) : false;
}

/**
 * Check if an integration supports a specific setting
 */
export function hasSetting(integrationId: string, settingKey: string): boolean {
  const capabilities = getCapabilities(integrationId);
  return capabilities ? capabilities.settings.includes(settingKey) : false;
}

/**
 * Get default value for a specific setting
 */
export function getSettingDefault(integrationId: string, settingKey: string): unknown {
  const capabilities = getCapabilities(integrationId);
  if (!capabilities || !capabilities.settingDefaults) {
    return undefined;
  }
  return capabilities.settingDefaults[settingKey];
}

/**
 * Get all settings with their defaults for an integration
 */
export function getDefaultSettings(integrationId: string): Record<string, unknown> {
  const capabilities = getCapabilities(integrationId);
  return capabilities?.settingDefaults || {};
}

/**
 * Get the account key name for an integration
 * Used to access the source account data in consolidated structure
 */
export function getAccountKeyName(integrationId: string): string | null {
  const capabilities = getCapabilities(integrationId);
  return capabilities?.accountKeyName || null;
}

/**
 * Get display name for an integration
 */
export function getDisplayName(integrationId: string): string {
  const capabilities = getCapabilities(integrationId);
  return capabilities?.displayName || integrationId;
}

/**
 * Get category mappings configuration for an integration
 */
export function getCategoryMappingsConfig(integrationId: string): { storageKey: string | null; sourceLabel: string | null } | null {
  const capabilities = getCapabilities(integrationId);
  if (!capabilities || !capabilities.hasCategorization) {
    return null;
  }
  return {
    storageKey: capabilities.categoryMappingsStorageKey,
    sourceLabel: capabilities.categorySourceLabel,
  };
}

/**
 * Get the icon URL for an integration: the manifest's high-resolution
 * `logoUrl` when it has one, otherwise the Google Favicon API URL.
 */
export function getFaviconUrl(integrationId: string, size: number = 128): string | null {
  const manifest = getManifest(integrationId);
  if (manifest?.logoUrl) return manifest.logoUrl;

  const domain = manifest?.faviconDomain;
  if (!domain) return null;
  return `https://www.google.com/s2/favicons?domain=${domain}&sz=${size}`;
}

