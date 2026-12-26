import injectionPoint, { selectAccountPageAccounts } from '../../../src/integrations/tdwebbroker/source/injectionPoint';
import { normalizeAccounts } from '../../../src/integrations/tdwebbroker/source/accounts';
import { CAD_NO, USD_NO, rawAccounts } from './helpers';

const [home, account] = injectionPoint.pageModes;

describe('tdwebbroker injection point — home', () => {
  it('is its own card before the market updates box on the home page', () => {
    expect(home.urlPattern.test('#/page/home/summary')).toBe(true);
    expect(home.urlPattern.test('#/page/account/holdings?accountId=x')).toBe(false);
    expect(home.selectors[0]).toEqual({ selector: 'td-wb-market-info-advisor-panel', insertMethod: 'insertBefore' });
    expect(home.selectors[1]).toEqual({ selector: 'td-wb-market-info', insertMethod: 'insertBefore' });
    expect(injectionPoint.containerStyle).toMatchObject({ border: '1px solid #cccccc', margin: '0 0 20px 0' });
    expect(injectionPoint.containerId).toBe('monarch-uploader-tdwebbroker');
  });
});

describe('tdwebbroker injection point — account page', () => {
  it('matches every account tab that names an account', () => {
    expect(account.urlPattern.test('#/page/account/holdings?accountId=abc')).toBe(true);
    expect(account.urlPattern.test('#/page/account/activity?view=x&accountId=abc')).toBe(true);
    expect(account.urlPattern.test('#/page/account/holdings')).toBe(false);
    expect(account.urlPattern.test('#/page/home/summary')).toBe(false);
  });

  it('is a compact card at the right end of the totals row', () => {
    expect(account).toMatchObject({ uiType: 'single-account', layout: 'compact' });
    expect(account.selectors).toEqual([
      { selector: '[aria-labelledby="td-wb-aria-accounts-totals-header-label"]', insertMethod: 'append' },
    ]);
    expect(account.containerStyle).toMatchObject({ border: 'none', padding: '0', margin: '0 0 0 auto', width: 'auto' });
    expect(account.selectAccounts).toBe(selectAccountPageAccounts);
  });
});

describe('selectAccountPageAccounts', () => {
  const other = rawAccounts({ cad: { id: 'other-cad', number: '99ZZ00S', groupNumber: '99ZZ00' } }).slice(0, 1);
  const accounts = normalizeAccounts([...rawAccounts(), ...other]);

  it('picks only the shown currency side', () => {
    const fromUsd = selectAccountPageAccounts(accounts, '#/page/account/holdings?accountId=api-id-usd');
    expect(fromUsd.map((a) => a.accountId)).toEqual([USD_NO]);
    const fromCad = selectAccountPageAccounts(accounts, '#/page/account/activity?accountId=api-id-cad&tab=1');
    expect(fromCad.map((a) => a.accountId)).toEqual([CAD_NO]);
  });

  it('keeps other accounts out', () => {
    const picked = selectAccountPageAccounts(accounts, '#/page/account/holdings?accountId=other-cad');
    expect(picked.map((a) => a.accountId)).toEqual(['99ZZ00S']);
  });

  it('decodes the id and finds nothing for an unknown or missing one', () => {
    expect(
      selectAccountPageAccounts(accounts, '#/page/account/holdings?accountId=api%2Did%2Dcad').map((a) => a.accountId),
    ).toEqual([CAD_NO]);
    expect(selectAccountPageAccounts(accounts, '#/page/account/holdings?accountId=nope')).toEqual([]);
    expect(selectAccountPageAccounts(accounts, '#/page/home/summary')).toEqual([]);
  });
});
