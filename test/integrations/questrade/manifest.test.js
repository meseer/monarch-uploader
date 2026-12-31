import * as questrade from '../../../src/integrations/questrade';
import { selectAccountPageAccounts } from '../../../src/integrations/questrade/source/injectionPoint';

const { manifest, injectionPoint } = questrade;

describe('questrade manifest', () => {
  it('keeps the storage keys of the version before the module', () => {
    expect(manifest.storageKeys).toEqual({
      accountsList: 'questrade_accounts_list',
      config: 'questrade_config',
      cache: null,
    });
    expect(manifest.accountKeyName).toBe('questradeAccount');
    expect(manifest.defaultLookbackDays).toBe(0);
  });

  it('keeps balances positive, for accounts mapped earlier too', () => {
    expect(manifest.settings).toContainEqual({ key: 'invertBalance', default: true });
    expect(manifest.accountDefaultsForAccount({})).toEqual({ settings: { invertBalance: true } });
  });

  it('exports the module parts', () => {
    ['createApi', 'createAuth', 'monarchMapper', 'syncHooks'].forEach((part) => expect(questrade[part]).toBeDefined());
  });
});

describe('questrade injection point', () => {
  const modeFor = (path) => injectionPoint.pageModes.find((mode) => mode.urlPattern.test(path))?.id;

  it('tells the summary and account pages apart', () => {
    expect(modeFor('/investing/summary')).toBe('home');
    expect(modeFor('/investing/summary/')).toBe('home');
    expect(modeFor('/investing/summary/accounts/acc-1')).toBe('account');
    expect(modeFor('/trading')).toBeUndefined();
  });

  it('injects before the shared sidebar component on both summary and account pages', () => {
    expect(injectionPoint.selectors).toEqual([
      { selector: 'app-general-account-sidebar', insertMethod: 'insertBefore' },
    ]);
    injectionPoint.pageModes.forEach((mode) => expect(mode.selectors).toBeUndefined());
  });

  it('syncs only the account an account page shows', () => {
    const accounts = [{ accountId: 'acc-1' }, { accountId: 'acc-2' }];
    expect(selectAccountPageAccounts(accounts, '/investing/summary/accounts/acc-2')).toEqual([{ accountId: 'acc-2' }]);
    expect(selectAccountPageAccounts(accounts, '/investing/summary/accounts/other')).toEqual([]);
  });

  it('styles only its own card', () => {
    const selectors = injectionPoint.customCss
      .replace(/\{[^}]*\}/g, ',')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    expect(selectors.length).toBeGreaterThan(5);
    selectors.forEach((selector) => expect(selector).toMatch(new RegExp(`^#${injectionPoint.containerId} `)));
  });
});
