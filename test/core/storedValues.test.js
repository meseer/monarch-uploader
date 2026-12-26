/**
 * Values that older versions stored, and Monarch's token: read, moved and removed
 * through the two stores in src/core/storageAdapter.ts
 * @vitest-environment-options {"url": "https://app.monarch.com/"}
 */
import { STORAGE } from '../../src/core/config';
import { isRegistered, registerIntegration } from '../../src/core/integrationRegistry';
import { browserStorage, setupStorage } from '../../src/core/storageAdapter';
import { clearAccountMapping, getLookbackForInstitution } from '../../src/core/utils';
import authService from '../../src/services/auth';
import accountService from '../../src/services/common/accountService';
import { getSetting } from '../../src/services/common/configStore';
import rogersbank from '../../src/integrations/rogersbank/manifest';
import { validateAndRefreshAccountMapping } from '../../src/api/monarchAccounts';

describe('stored values', () => {
  let stored;
  beforeEach(() => {
    if (!isRegistered('rogersbank'))
      registerIntegration({ manifest: rogersbank, api: {}, auth: {}, injectionPoint: {} });
    stored = {};
    global.GM_getValue = vi.fn((key, fallback) => (key in stored ? stored[key] : fallback));
    global.GM_setValue = vi.fn((key, value) => {
      stored[key] = value;
    });
    global.GM_deleteValue = vi.fn((key) => {
      delete stored[key];
    });
    global.GM_listValues = vi.fn(() => Object.keys(stored));
  });

  it('are reached through either store', () => {
    setupStorage.set('a', 1);
    browserStorage.set('b', 2);
    expect(stored).toEqual({ a: 1, b: 2 });
    expect([setupStorage.get('a'), browserStorage.get('b'), setupStorage.get('c', 'none')]).toEqual([1, 2, 'none']);
    setupStorage.delete('a');
    expect(browserStorage.listKeys()).toEqual(['b']);
  });

  it('moves the old lookback setting of Rogers Bank once', () => {
    stored[STORAGE.ROGERSBANK_LOOKBACK_DAYS] = 12;
    expect(getLookbackForInstitution('rogersbank')).toBe(12);
    expect(stored).not.toHaveProperty(STORAGE.ROGERSBANK_LOOKBACK_DAYS);
    expect(getSetting('rogersbank', 'lookbackDays')).toBe(12);
  });

  it('removes the old account mappings of Rogers Bank, and nothing else', async () => {
    stored[`${STORAGE.ROGERSBANK_ACCOUNT_MAPPING_PREFIX}1`] = '{}';
    stored.other = 'stays';
    await clearAccountMapping({ hostname: 'selfserve.rogersbank.com' });
    expect(stored).toEqual({ other: 'stays' });
  });

  it('removes what an old version kept for an account after enough syncs', () => {
    const account = { rogersbankAccount: { id: '1' }, monarchAccount: { id: 'm1' }, successfulSyncCount: 5 };
    accountService.saveAccounts('rogersbank', [account]);
    const old = [
      STORAGE.ROGERSBANK_ACCOUNT_MAPPING_PREFIX,
      STORAGE.ROGERSBANK_LAST_UPLOAD_DATE_PREFIX,
      STORAGE.ROGERSBANK_UPLOADED_REFS_PREFIX,
      STORAGE.ROGERSBANK_LAST_CREDIT_LIMIT_PREFIX,
      STORAGE.ROGERSBANK_BALANCE_CHECKPOINT_PREFIX,
    ].map((prefix) => `${prefix}1`);
    old.forEach((key) => {
      stored[key] = '[]';
    });
    expect(accountService.cleanupLegacyStorage('rogersbank', '1')).toEqual({
      cleaned: true,
      keysDeleted: 5,
      keys: old,
    });
    expect(Object.keys(stored)).toEqual([STORAGE.ROGERSBANK_ACCOUNTS_LIST]);
  });

  it('keeps a mapping fresh, and forgets it when Monarch no longer has the account', async () => {
    const account = { id: 'm1', displayName: 'Card', displayBalance: 5, type: { name: 'credit' }, isManual: true };
    stored[STORAGE.MONARCH_CSRF_TOKEN] = 'token';
    stored[STORAGE.MONARCH_SESSION_EXPIRES_AT] = '2099-01-01T00:00:00Z';
    global.GM_xmlhttpRequest = vi.fn(({ onload }) =>
      onload({ status: 200, responseText: JSON.stringify({ data: { accounts: [account] } }) }),
    );
    expect((await validateAndRefreshAccountMapping('m1', 'mapping')).valid).toBe(true);
    expect(JSON.parse(stored.mapping)).toMatchObject({ id: 'm1', displayName: 'Card', currentBalance: 5 });
    expect((await validateAndRefreshAccountMapping('gone', 'mapping', 'Old card')).warningMessage).toContain(
      'Old card',
    );
    expect(stored).not.toHaveProperty('mapping');
  });

  it("keeps Monarch's request token for the banks' pages", () => {
    vi.useFakeTimers();
    document.cookie = 'csrftoken=from-monarch';
    localStorage.setItem(
      'persist:root',
      JSON.stringify({ user: JSON.stringify({ session_expires_at: '2099-01-01T00:00:00Z' }) }),
    );
    authService.setupMonarchTokenCapture();
    expect(stored[STORAGE.MONARCH_CSRF_TOKEN]).toBe('from-monarch');
    vi.useRealTimers();
    localStorage.clear();
  });
});
