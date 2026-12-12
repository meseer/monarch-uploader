import type { IntegrationInjectionPoint } from '../../types';

/** An account page's hash carries the opaque API id of the account it shows. */
const ACCOUNT_PAGE = /^#\/page\/account\/[^?]*\?(?:[^#]*&)?accountId=([^&#]+)/;

/**
 * The account an upload on an account page syncs: only the one the page
 * shows, in the currency selected there. Each currency side is its own
 * account (and Monarch account), so the other side is left alone. The opaque
 * id is compared in memory only; it is never stored.
 *
 * @param accounts - Discovered accounts (TdAccount shape)
 * @param url - `location.hash`
 * @returns The page's account, or an empty list when the id is not found
 */
export function selectAccountPageAccounts(
  accounts: Record<string, unknown>[],
  url: string,
): Record<string, unknown>[] {
  const apiId = ACCOUNT_PAGE.exec(url)?.[1];
  if (!apiId) return [];
  const shown = accounts.find((account) => account.apiId === decodeURIComponent(apiId));
  return shown ? [shown] : [];
}

/** WebBroker's green for links and actions. */
export const TD_GREEN = '#038203';

/** The grey hairline WebBroker draws around its home-page cards. */
const TD_CARD_BORDER = '1px solid #cccccc';

/**
 * The uploader is its own card in the home page's right column, directly
 * above the bordered box that holds "Your market updates".
 * `<td-wb-market-info-advisor-panel>` is the Angular component that draws
 * that box; inserting before it (not inside it) keeps the two cards
 * separate. Tag names are stable, unlike the generated `_ngcontent`
 * attributes. The SPA routes by hash.
 */
const injectionPoint: IntegrationInjectionPoint = {
  selectors: [],
  isSPA: true,
  pageModes: [
    {
      id: 'home',
      urlPattern: /^#\/page\/home\/summary/,
      uiType: 'all-accounts',
      selectors: [
        { selector: 'td-wb-market-info-advisor-panel', insertMethod: 'insertBefore' },
        { selector: 'td-wb-market-info', insertMethod: 'insertBefore' },
      ],
      layout: 'compact',
    },
    {
      // Account details (every tab: holdings, activity, ...). A compact card
      // at the right end of the totals row (Total Value, Cash, Investments):
      // the row is 85px tall with ~700px free, so the card fits without
      // making it taller. The row is the region labelled by the hidden
      // `#td-wb-aria-accounts-totals-header-label` heading. A single
      // selector, so no earlier-rendering fallback can win a race. Syncs only
      // this account, in the selected currency.
      id: 'account',
      urlPattern: ACCOUNT_PAGE,
      uiType: 'single-account',
      selectAccounts: selectAccountPageAccounts,
      selectors: [
        { selector: '[aria-labelledby="td-wb-aria-accounts-totals-header-label"]', insertMethod: 'append' },
      ],
      layout: 'compact',
      containerStyle: {
        border: 'none',
        padding: '0',
        margin: '0 0 0 auto',
        width: 'auto',
      },
    },
  ],
  appPagePatterns: [/^#\/page\//],
  skipPatterns: [/login/i, /logout/i, /signin/i],
  containerId: 'monarch-uploader-tdwebbroker',
  // A white, square card with the page's grey hairline and its 20px row gap.
  containerStyle: {
    background: '#ffffff',
    border: TD_CARD_BORDER,
    borderRadius: '0',
    boxShadow: 'none',
    padding: '16px 12px',
    margin: '0 0 20px 0',
    maxWidth: 'none',
    buttonColor: TD_GREEN,
  },
};

export default injectionPoint;
