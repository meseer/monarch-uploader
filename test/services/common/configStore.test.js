/**
 * Tests for configStore service
 */

import {
  getConfigStorageKey,
  getConfig,
  saveConfig,
  updateConfigSection,
  clearAuth,
  getSettings,
  getSetting,
  setSetting,
  getCategoryMappings,
  saveCategoryMappings,
  getCategoryMapping,
  setCategoryMapping,
  deleteCategoryMapping,
  clearCategoryMappings,
  getHoldingsMappings,
  saveHoldingsMappings,
  getHoldingMapping,
  saveHoldingMapping,
  deleteHoldingMapping,
  clearHoldingsMappings,
  hasConfig,
  deleteLegacyKeys,
} from '../../../src/services/common/configStore';
import { registerIntegration, clearRegistry } from '../../../src/core/integrationRegistry';
import { getLookbackForInstitution } from '../../../src/core/utils';
import canadalifeManifest from '../../../src/integrations/canadalife/manifest';
import mbnaManifest from '../../../src/integrations/mbna/manifest';
import * as configStoreModule2 from '../../../src/services/common/configStore';

describe('configStore', () => {
  let gmStore;

  beforeEach(() => {
    vi.clearAllMocks();
    // Set up in-memory GM storage for realistic testing
    gmStore = {};
    GM_getValue.mockImplementation((key, defaultValue) => {
      return key in gmStore ? gmStore[key] : defaultValue;
    });
    GM_setValue.mockImplementation((key, value) => {
      gmStore[key] = value;
    });
    GM_deleteValue.mockImplementation((key) => {
      delete gmStore[key];
    });
    GM_listValues.mockImplementation(() => Object.keys(gmStore));
    registerIntegration({
      manifest: canadalifeManifest,
      api: {},
      auth: {},
      injectionPoint: { selectors: [], containerId: 'x' },
    });
  });

  afterEach(() => clearRegistry());

  // ============================================
  // CORE CONFIG OPERATIONS
  // ============================================

  describe('getConfigStorageKey', () => {
    it('returns storage key for wealthsimple', () => {
      expect(getConfigStorageKey('wealthsimple')).toBe('wealthsimple_config');
    });

    it('returns storage key for canadalife', () => {
      expect(getConfigStorageKey('canadalife')).toBe('canadalife_config');
    });

    it('returns storage key for rogersbank', () => {
      expect(getConfigStorageKey('rogersbank')).toBe('rogersbank_config');
    });

    it('returns null for unknown integration', () => {
      expect(getConfigStorageKey('unknown')).toBeNull();
    });
  });

  describe('getConfig / saveConfig', () => {
    it('returns empty object when no config exists', () => {
      expect(getConfig('wealthsimple')).toEqual({});
    });

    it('returns empty object for unknown integration', () => {
      expect(getConfig('unknown')).toEqual({});
    });

    it('saves and retrieves config', () => {
      const config = {
        auth: { token: 'abc123' },
        settings: { lookbackDays: 7 },
      };
      saveConfig('wealthsimple', config);
      expect(getConfig('wealthsimple')).toEqual(config);
    });

    it('returns false when saving for unknown integration', () => {
      expect(saveConfig('unknown', {})).toBe(false);
    });

    it('returns true on successful save', () => {
      expect(saveConfig('wealthsimple', { auth: {} })).toBe(true);
    });

    it('handles corrupted JSON gracefully', () => {
      GM_setValue('wealthsimple_config', 'not-json');
      expect(getConfig('wealthsimple')).toEqual({});
    });
  });

  describe('updateConfigSection', () => {
    it('creates section if it does not exist', () => {
      updateConfigSection('wealthsimple', 'auth', { token: 'abc' });
      const config = getConfig('wealthsimple');
      expect(config.auth).toEqual({ token: 'abc' });
    });

    it('merges into existing section without overwriting other keys', () => {
      saveConfig('wealthsimple', {
        auth: { token: 'abc', identityId: 'id1' },
      });
      updateConfigSection('wealthsimple', 'auth', { token: 'xyz' });
      const config = getConfig('wealthsimple');
      expect(config.auth).toEqual({ token: 'xyz', identityId: 'id1' });
    });

    it('does not affect other sections', () => {
      saveConfig('wealthsimple', {
        auth: { token: 'abc' },
        settings: { lookbackDays: 7 },
      });
      updateConfigSection('wealthsimple', 'auth', { token: 'xyz' });
      const config = getConfig('wealthsimple');
      expect(config.settings).toEqual({ lookbackDays: 7 });
    });
  });

  // ============================================
  // LEGACY AUTH CLEANUP
  // ============================================

  describe('legacy auth cleanup', () => {
    it('has no function that writes or reads an auth section (ADR-010)', () => {
      const configStoreModule = configStoreModule2;

      expect(configStoreModule.setAuth).toBeUndefined();
      expect(configStoreModule.getAuth).toBeUndefined();
      expect(configStoreModule.default.setAuth).toBeUndefined();
      expect(configStoreModule.default.getAuth).toBeUndefined();
    });

    it('clearAuth removes an auth section left by an older version', () => {
      saveConfig('wealthsimple', { auth: { accessToken: 'token' } });
      clearAuth('wealthsimple');
      expect(getConfig('wealthsimple')).toEqual({});
    });

    it('clearAuth preserves other sections', () => {
      saveConfig('wealthsimple', {
        auth: { token: 'abc' },
        settings: { lookbackDays: 7 },
      });
      clearAuth('wealthsimple');
      const config = getConfig('wealthsimple');
      expect(config.auth).toBeUndefined();
      expect(config.settings).toEqual({ lookbackDays: 7 });
    });
  });

  // ============================================
  // SETTINGS OPERATIONS
  // ============================================

  describe('settings operations', () => {
    it('getSettings returns empty object when no settings exist', () => {
      expect(getSettings('canadalife')).toEqual({});
    });

    it('getSetting returns default when key is not set', () => {
      expect(getSetting('canadalife', 'lookbackDays', 7)).toBe(7);
    });

    it('getSetting returns stored value over default', () => {
      setSetting('canadalife', 'lookbackDays', 14);
      expect(getSetting('canadalife', 'lookbackDays', 7)).toBe(14);
    });

    it('getSetting handles value of 0 correctly', () => {
      setSetting('canadalife', 'lookbackDays', 0);
      expect(getSetting('canadalife', 'lookbackDays', 7)).toBe(0);
    });

    it('getSetting handles value of false correctly', () => {
      setSetting('canadalife', 'someFlag', false);
      expect(getSetting('canadalife', 'someFlag', true)).toBe(false);
    });

    it('setSetting preserves other settings', () => {
      setSetting('canadalife', 'lookbackDays', 7);
      setSetting('canadalife', 'retentionDays', 91);
      const settings = getSettings('canadalife');
      expect(settings.lookbackDays).toBe(7);
      expect(settings.retentionDays).toBe(91);
    });
  });

  // ============================================
  // CATEGORY MAPPINGS OPERATIONS
  // ============================================

  describe('category mappings operations', () => {
    it('getCategoryMappings returns empty object when none exist', () => {
      expect(getCategoryMappings('rogersbank')).toEqual({});
    });

    it('saveCategoryMappings and getCategoryMappings round-trip', () => {
      const mappings = {
        'GROCERY STORE': 'Groceries',
        'GAS STATION': 'Auto & Transport',
      };
      saveCategoryMappings('rogersbank', mappings);
      expect(getCategoryMappings('rogersbank')).toEqual(mappings);
    });

    it('getCategoryMapping returns specific mapping', () => {
      saveCategoryMappings('wealthsimple', { 'AMAZON.CA': 'Shopping' });
      expect(getCategoryMapping('wealthsimple', 'AMAZON.CA')).toBe('Shopping');
    });

    it('getCategoryMapping returns null for missing key', () => {
      expect(getCategoryMapping('wealthsimple', 'NONEXISTENT')).toBeNull();
    });

    it('setCategoryMapping adds a new mapping', () => {
      setCategoryMapping('rogersbank', 'RESTAURANT', 'Food & Dining');
      expect(getCategoryMapping('rogersbank', 'RESTAURANT')).toBe('Food & Dining');
    });

    it('setCategoryMapping updates existing mapping', () => {
      setCategoryMapping('rogersbank', 'RESTAURANT', 'Food & Dining');
      setCategoryMapping('rogersbank', 'RESTAURANT', 'Restaurants');
      expect(getCategoryMapping('rogersbank', 'RESTAURANT')).toBe('Restaurants');
    });

    it('deleteCategoryMapping removes a mapping', () => {
      setCategoryMapping('rogersbank', 'A', 'Cat A');
      setCategoryMapping('rogersbank', 'B', 'Cat B');
      deleteCategoryMapping('rogersbank', 'A');
      expect(getCategoryMapping('rogersbank', 'A')).toBeNull();
      expect(getCategoryMapping('rogersbank', 'B')).toBe('Cat B');
    });

    it('clearCategoryMappings removes all mappings', () => {
      setCategoryMapping('rogersbank', 'A', 'Cat A');
      setCategoryMapping('rogersbank', 'B', 'Cat B');
      clearCategoryMappings('rogersbank');
      expect(getCategoryMappings('rogersbank')).toEqual({});
    });

    it('category operations preserve other config sections', () => {
      setSetting('wealthsimple', 'lookbackDays', 7);
      setCategoryMapping('wealthsimple', 'MERCHANT', 'Category');
      const config = getConfig('wealthsimple');
      expect(config.settings.lookbackDays).toBe(7);
      expect(config.categoryMappings.MERCHANT).toBe('Category');
    });
  });

  // ============================================
  // HOLDINGS MAPPINGS OPERATIONS
  // ============================================

  describe('holdings mappings operations', () => {
    const sampleMapping = {
      securityId: 'monarch-sec-1',
      holdingId: 'monarch-hold-1',
      symbol: 'VFV',
    };

    it('getHoldingsMappings returns empty object when none exist', () => {
      expect(getHoldingsMappings('wealthsimple')).toEqual({});
    });

    it('saveHoldingsMappings and getHoldingsMappings round-trip', () => {
      const mappings = {
        'sec-uuid-1': sampleMapping,
        'sec-uuid-2': { securityId: 's2', holdingId: 'h2', symbol: 'XEQT' },
      };
      saveHoldingsMappings('wealthsimple', mappings);
      expect(getHoldingsMappings('wealthsimple')).toEqual(mappings);
    });

    it('getHoldingMapping returns specific mapping', () => {
      saveHoldingsMappings('canadalife', { 'sec-1': sampleMapping });
      expect(getHoldingMapping('canadalife', 'sec-1')).toEqual(sampleMapping);
    });

    it('getHoldingMapping returns null for missing key', () => {
      expect(getHoldingMapping('canadalife', 'nonexistent')).toBeNull();
    });

    it('saveHoldingMapping adds a new mapping with normalized structure', () => {
      saveHoldingMapping('wealthsimple', 'sec-abc', {
        securityId: 's1',
        holdingId: 'h1',
        symbol: 'VFV',
        extraField: 'ignored',
      });
      expect(getHoldingMapping('wealthsimple', 'sec-abc')).toEqual({
        securityId: 's1',
        holdingId: 'h1',
        symbol: 'VFV',
      });
    });

    it('saveHoldingMapping fills missing fields with null', () => {
      saveHoldingMapping('wealthsimple', 'sec-xyz', { symbol: 'XEQT' });
      expect(getHoldingMapping('wealthsimple', 'sec-xyz')).toEqual({
        securityId: null,
        holdingId: null,
        symbol: 'XEQT',
      });
    });

    it('saveHoldingMapping preserves other mappings', () => {
      saveHoldingMapping('wealthsimple', 'sec-1', sampleMapping);
      saveHoldingMapping('wealthsimple', 'sec-2', { securityId: 's2', holdingId: 'h2', symbol: 'XEQT' });
      expect(getHoldingMapping('wealthsimple', 'sec-1')).toEqual(sampleMapping);
      expect(getHoldingMapping('wealthsimple', 'sec-2')).toBeTruthy();
    });

    it('deleteHoldingMapping removes a mapping', () => {
      saveHoldingMapping('canadalife', 'sec-1', sampleMapping);
      saveHoldingMapping('canadalife', 'sec-2', { securityId: 's2', holdingId: 'h2', symbol: 'XEQT' });
      const result = deleteHoldingMapping('canadalife', 'sec-1');
      expect(result).toBe(true);
      expect(getHoldingMapping('canadalife', 'sec-1')).toBeNull();
      expect(getHoldingMapping('canadalife', 'sec-2')).toBeTruthy();
    });

    it('deleteHoldingMapping returns false for nonexistent key', () => {
      expect(deleteHoldingMapping('canadalife', 'nonexistent')).toBe(false);
    });

    it('clearHoldingsMappings removes all mappings', () => {
      saveHoldingMapping('wealthsimple', 'sec-1', sampleMapping);
      saveHoldingMapping('wealthsimple', 'sec-2', { securityId: 's2', holdingId: 'h2', symbol: 'X' });
      clearHoldingsMappings('wealthsimple');
      expect(getHoldingsMappings('wealthsimple')).toEqual({});
    });

    it('holdings operations preserve other config sections', () => {
      setSetting('wealthsimple', 'lookbackDays', 7);
      setCategoryMapping('wealthsimple', 'M', 'Cat');
      saveHoldingMapping('wealthsimple', 'sec-1', sampleMapping);
      const config = getConfig('wealthsimple');
      expect(config.settings.lookbackDays).toBe(7);
      expect(config.categoryMappings.M).toBe('Cat');
      expect(config.holdingsMappings['sec-1']).toEqual(sampleMapping);
    });
  });

  // ============================================
  // MIGRATION HELPERS
  // ============================================

  describe('migration helpers', () => {
    it('hasConfig returns false when no config exists', () => {
      expect(hasConfig('wealthsimple')).toBe(false);
    });

    it('hasConfig returns true when config exists', () => {
      saveConfig('wealthsimple', { auth: { token: 'abc' } });
      expect(hasConfig('wealthsimple')).toBe(true);
    });

    it('hasConfig returns false for empty config object', () => {
      saveConfig('wealthsimple', {});
      expect(hasConfig('wealthsimple')).toBe(false);
    });

    it('deleteLegacyKeys deletes specified keys', () => {
      GM_setValue('legacy_key_1', 'value1');
      GM_setValue('legacy_key_2', 'value2');
      GM_setValue('keep_this', 'value3');

      deleteLegacyKeys(['legacy_key_1', 'legacy_key_2']);

      expect(GM_getValue('legacy_key_1', null)).toBeNull();
      expect(GM_getValue('legacy_key_2', null)).toBeNull();
      expect(GM_getValue('keep_this', null)).toBe('value3');
    });
  });

  // ============================================
  // CROSS-INTEGRATION ISOLATION
  // ============================================

  describe('cross-integration isolation', () => {
    it('configs for different integrations are independent', () => {
      setCategoryMapping('wealthsimple', 'M', 'ws-category');
      setCategoryMapping('rogersbank', 'M', 'rb-category');
      setSetting('wealthsimple', 'lookbackDays', 7);
      setSetting('rogersbank', 'lookbackDays', 14);

      expect(getCategoryMapping('wealthsimple', 'M')).toBe('ws-category');
      expect(getCategoryMapping('rogersbank', 'M')).toBe('rb-category');
      expect(getSetting('wealthsimple', 'lookbackDays', 0)).toBe(7);
      expect(getSetting('rogersbank', 'lookbackDays', 0)).toBe(14);
    });

    it('clearing one integration config does not affect another', () => {
      setSetting('wealthsimple', 'lookbackDays', 7);
      setSetting('canadalife', 'lookbackDays', 3);
      saveConfig('wealthsimple', {});
      expect(getSetting('canadalife', 'lookbackDays', 0)).toBe(3);
    });
  });

  // ============================================
  // MODULAR INTEGRATIONS (REGISTRY FALLBACK)
  // ============================================

  describe('modular integrations resolved through the registry', () => {
    /** Register a modular integration with the minimum the registry requires */
    const register = (manifest) =>
      registerIntegration({
        manifest,
        api: { fetch: vi.fn() },
        auth: { checkStatus: vi.fn() },
        injectionPoint: { selectors: [] },
      });

    afterEach(() => {
      clearRegistry();
    });

    it('resolves the config storage key from the integration manifest', () => {
      register(mbnaManifest);
      expect(getConfigStorageKey('mbna')).toBe('mbna_config');
    });

    it('resolves the config storage key for any modular integration, not just mbna', () => {
      register({
        id: 'newbank',
        displayName: 'New Bank',
        storageKeys: { accountsList: 'newbank_accounts_list', config: 'newbank_config', cache: null },
      });

      expect(getConfigStorageKey('newbank')).toBe('newbank_config');
    });

    it('returns null when the integration is not registered', () => {
      expect(getConfigStorageKey('mbna')).toBeNull();
    });

    it('returns null when a registered manifest declares no config key', () => {
      register({
        id: 'nocfg',
        displayName: 'No Config',
        storageKeys: { accountsList: 'nocfg_accounts_list', config: null, cache: null },
      });

      expect(getConfigStorageKey('nocfg')).toBeNull();
    });

    it('round-trips a full config through saveConfig/getConfig', () => {
      register(mbnaManifest);

      expect(saveConfig('mbna', { settings: { lookbackDays: 30 } })).toBe(true);
      expect(getConfig('mbna')).toEqual({ settings: { lookbackDays: 30 } });
      expect(gmStore.mbna_config).toBe(JSON.stringify({ settings: { lookbackDays: 30 } }));
    });

    it('deletes a legacy auth section for a modular integration', () => {
      register(mbnaManifest);
      saveConfig('mbna', { auth: { sessionActive: true }, settings: { lookbackDays: 30 } });

      expect(clearAuth('mbna')).toBe(true);
      expect(getConfig('mbna')).toEqual({ settings: { lookbackDays: 30 } });
    });

    // Regression: every mbna config write used to return false and be discarded
    // because configStore only knew the four hardcoded legacy integrations.
    it('persists an mbna lookbackDays setting to storage', () => {
      register(mbnaManifest);

      expect(setSetting('mbna', 'lookbackDays', 30)).toBe(true);
      expect(getSetting('mbna', 'lookbackDays', undefined)).toBe(30);
    });

    it('makes a saved mbna lookback win over the manifest default', () => {
      register(mbnaManifest);
      expect(mbnaManifest.defaultLookbackDays).toBe(7);

      setSetting('mbna', 'lookbackDays', 30);

      expect(getLookbackForInstitution('mbna')).toBe(30);
    });

    it('persists an mbna category mapping across reads', () => {
      register(mbnaManifest);

      expect(setCategoryMapping('mbna', 'TIM HORTONS', 'Coffee Shops')).toBe(true);
      expect(getCategoryMapping('mbna', 'TIM HORTONS')).toBe('Coffee Shops');
      expect(getCategoryMappings('mbna')).toEqual({ 'TIM HORTONS': 'Coffee Shops' });
    });
  });
});
