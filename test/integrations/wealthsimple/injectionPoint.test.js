/**
 * @vitest-environment jsdom
 *
 * Where the card goes on the Wealthsimple site, against markup that mirrors its
 * nesting (hashed class names left out, since the selectors ignore them).
 */

import injectionPoint, {
  selectAccountPageAccounts,
} from '../../../src/integrations/wealthsimple/source/injectionPoint';
import { findTarget, insertElement } from '../../../src/ui/generic/injection';

const HOLDINGS_CARD = `
  <div id="holdings-card">
    <div id="card-body">
      <div>
        <div>
          <div><div role="radiogroup" aria-label="Holdings or watchlist"></div></div>
          <div><a data-testid="holdings-dashboard-link" href="/app/holdings-dashboard"></a></div>
        </div>
      </div>
    </div>
  </div>`;

const ACCOUNT_ACTIONS = `
  <div id="account-header"></div>
  <div id="account-actions">
    <div>
      <button aria-label="Add money"></button>
      <button aria-label="Transfer money"></button>
    </div>
  </div>`;

const find = () => findTarget(injectionPoint.selectors);
const byId = (id) => document.getElementById(id);

function render(html) {
  document.body.innerHTML = `<div id="main">${html}</div>`;
}

describe('Wealthsimple card placement', () => {
  test('goes on top of the holdings card', () => {
    render(HOLDINGS_CARD);

    const { element, insertMethod } = find();
    const card = document.createElement('div');
    insertElement(card, element, insertMethod);

    expect(byId('holdings-card').firstElementChild).toBe(card);
  });

  test('finds the holdings card without the watchlist toggle', () => {
    render(HOLDINGS_CARD);
    document.querySelector('[role="radiogroup"]').remove();

    expect(find().element).toBe(byId('holdings-card'));
  });

  test.each([
    ['with deposits', false],
    ['without deposits', true],
  ])('goes above the quick actions of an account %s', (_label, removeAdd) => {
    render(ACCOUNT_ACTIONS);
    if (removeAdd) document.querySelector('[aria-label="Add money"]').remove();

    const { element, insertMethod } = find();
    const card = document.createElement('div');
    insertElement(card, element, insertMethod);

    expect([...byId('main').children]).toEqual([byId('account-header'), card, byId('account-actions')]);
  });

  test.each([
    [
      '',
      '<button id="wallet"><div><div><img src="https://assets.example.com/images/credit-card-wallet-back.png"></div><span>View card details</span></div></button>',
    ],
    [' in older layouts', '<button id="wallet" aria-label="View card details"></button>'],
  ])('goes above the picture of a credit card%s', (_label, wallet) => {
    render(`<button>Make a payment</button>${wallet}`);

    expect(find()).toEqual({ element: byId('wallet'), insertMethod: 'insertBefore' });
  });

  test('prefers the holdings card when a page has both', () => {
    render(ACCOUNT_ACTIONS + HOLDINGS_CARD);

    expect(find().element).toBe(byId('holdings-card'));
  });

  test('uses the last of the containers of older layouts', () => {
    render('<div class="kOjAGq"></div><div class="kOjAGq" id="last"></div>');

    expect(find().element).toBe(byId('last'));
  });

  test('finds nothing on other pages, or when the nesting is not as expected', () => {
    render('<p></p>');
    expect(find()).toBeNull();

    document.body.innerHTML = '<div role="radiogroup" aria-label="Holdings or watchlist"></div>';
    expect(find()).toBeNull();
  });
});

describe('Wealthsimple account pages', () => {
  const accounts = [{ accountId: 'acct-a' }, { accountId: 'acct-b' }];
  const [accountMode, homeMode] = injectionPoint.pageModes;

  test('sync only the account they show', () => {
    expect(selectAccountPageAccounts(accounts, 'https://my.wealthsimple.com/app/account-details/acct-b?tab=1')).toEqual(
      [accounts[1]],
    );
    expect(selectAccountPageAccounts(accounts, 'https://my.wealthsimple.com/app/account-details/other')).toEqual([]);
  });

  test('are told apart from the other pages', () => {
    expect(accountMode.urlPattern.test('/app/account-details/acct-a')).toBe(true);
    expect(accountMode.urlPattern.test('/app/home')).toBe(false);
    expect(homeMode.selectAccounts).toBeUndefined();
  });
});
