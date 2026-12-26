import * as canadalife from '../../../src/integrations/canadalife';

const { manifest, injectionPoint } = canadalife;

describe('canadalife manifest', () => {
  it('keeps the storage keys and ID prefix of the version before the module', () => {
    expect(manifest.storageKeys).toEqual({
      accountsList: 'canadalife_accounts_list',
      config: 'canadalife_config',
      cache: null,
    });
    expect(manifest.accountKeyName).toBe('canadalifeAccount');
    expect(manifest.txIdPrefix).toBe('cl-tx');
    expect(manifest.defaultLookbackDays).toBe(1);
  });

  it('keeps balances positive, for accounts mapped earlier too', () => {
    expect(manifest.settings).toContainEqual({ key: 'invertBalance', default: true });
    expect(manifest.accountDefaultsForAccount({})).toEqual({ settings: { invertBalance: true } });
  });

  it('exports the module parts', () => {
    ['createApi', 'createAuth', 'monarchMapper', 'syncHooks'].forEach((part) => expect(canadalife[part]).toBeDefined());
  });
});

describe('canadalife injection point', () => {
  it('shows the card on the portal pages only', () => {
    const [mode] = injectionPoint.pageModes;
    expect(mode.urlPattern.test('/s/activity-reports')).toBe(true);
    expect(mode.urlPattern.test('#section')).toBe(true);
    expect(mode.urlPattern.test('/climsMyLogin')).toBe(false);
    expect(injectionPoint.appPagePatterns.some((pattern) => pattern.test('/climsMyLogin'))).toBe(false);
  });

  it('styles only its own card', () => {
    const selectors = injectionPoint.customCss
      .replace(/\{[^}]*\}/g, ',')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    expect(selectors.length).toBeGreaterThan(3);
    selectors.forEach((selector) => expect(selector).toMatch(new RegExp(`^#${injectionPoint.containerId} `)));
  });
});
