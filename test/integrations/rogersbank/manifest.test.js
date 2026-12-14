/**
 * Tests for the Rogers Bank manifest and injection point
 *
 * The manifest keeps the storage keys, settings and ID prefix of the legacy
 * integration, so existing users' data carries over unchanged.
 */

import manifest from '../../../src/integrations/rogersbank/manifest';
import injectionPoint from '../../../src/integrations/rogersbank/source/injectionPoint';
import * as rogersbank from '../../../src/integrations/rogersbank';
import { AVAILABLE_INTEGRATIONS } from '../../../src/integrations';
import { INTEGRATIONS, INTEGRATION_CAPABILITIES } from '../../../src/core/integrationCapabilities';
import { STORAGE } from '../../../src/core/config';

describe('Rogers Bank manifest', () => {
  test('keeps the legacy identity and storage keys', () => {
    expect(manifest.id).toBe(INTEGRATIONS.ROGERSBANK);
    expect(manifest.displayName).toBe('Rogers Bank');
    expect(manifest.storageKeys.accountsList).toBe(STORAGE.ROGERSBANK_ACCOUNTS_LIST);
    expect(manifest.storageKeys.config).toBe(STORAGE.ROGERSBANK_CONFIG);
    expect(manifest.accountKeyName).toBe('rogersbankAccount');
    expect(manifest.txIdPrefix).toBe('rb-tx');
    expect(manifest.defaultLookbackDays).toBe(7);
  });

  test('matches the self-serve site', () => {
    expect(manifest.matchDomains).toEqual(['selfserve.rogersbank.com']);
    expect(manifest.matchUrls).toEqual(['https://selfserve.rogersbank.com/*']);
  });

  test('declares the credit card capabilities', () => {
    expect(manifest.capabilities).toEqual(expect.objectContaining({
      hasTransactions: true,
      hasDeduplication: true,
      hasBalanceHistory: true,
      hasCreditLimit: true,
      hasHoldings: false,
      hasBalanceReconstruction: true,
      hasCategorization: true,
      hasCardholders: true,
    }));
    expect(manifest.categoryConfig.sourceLabel).toBe('Bank Category');
  });

  test('keeps the legacy per-account setting defaults', () => {
    const defaults = Object.fromEntries(manifest.settings.map(({ key, default: value }) => [key, value]));

    expect(defaults).toEqual({
      storeTransactionDetailsInNotes: false,
      transactionRetentionDays: 91,
      transactionRetentionCount: 1000,
      includePendingTransactions: true,
      invertBalance: false,
      skipCategorization: false,
      cardholderOwnerMode: 'off',
      cardholderTagMode: 'off',
    });
  });

  test('stores no credentials', () => {
    expect(manifest.configSchema.auth).toEqual([]);
  });

  test('is registered as a modular integration, not a legacy one', () => {
    expect(AVAILABLE_INTEGRATIONS.map((integration) => integration.manifest.id)).toContain('rogersbank');
    expect(INTEGRATION_CAPABILITIES[INTEGRATIONS.ROGERSBANK]).toBeUndefined();
  });

  test('exports every module part', () => {
    expect(rogersbank.manifest).toBe(manifest);
    expect(rogersbank.injectionPoint).toBe(injectionPoint);
    expect(typeof rogersbank.createApi).toBe('function');
    expect(typeof rogersbank.createAuth).toBe('function');
    expect(typeof rogersbank.syncHooks.fetchTransactions).toBe('function');
  });
});

describe('Rogers Bank injection point', () => {
  const [pageMode] = injectionPoint.pageModes;

  test('keeps the legacy container ID, width and brand color', () => {
    expect(injectionPoint.containerId).toBe('rogersbank-balance-uploader-container');
    expect(injectionPoint.containerStyle).toEqual({
      background: '#FFFFFF',
      border: 'none',
      borderRadius: '15px',
      boxShadow: '0 10px 20px rgba(73, 72, 72, 0.15)',
      padding: '20px',
      margin: '20px 0',
      maxWidth: '380px',
      fontFamily: 'ui-sans-serif, system-ui, sans-serif',
      buttonColor: '#DA291C',
    });
  });

  test('appends to the Mastercard section', () => {
    expect(pageMode.selectors).toEqual([
      { selector: 'section[aria-labelledby="master-card-section"]', insertMethod: 'append' },
    ]);
  });

  test.each(['/', '/home', '/dashboard', '/account', '/accounts', '/accounts/', '/master-card/summary'])(
    'shows the uploader on %s',
    (path) => {
      expect(pageMode.urlPattern.test(path)).toBe(true);
    },
  );

  test.each(['/profile', '/statements', '/accounts/details'])('does not show the uploader on %s', (path) => {
    expect(pageMode.urlPattern.test(path)).toBe(false);
  });
});
