import type { IntegrationInjectionPoint } from '../../types';

const CONTAINER_ID = 'monarch-uploader-wealthsimple';

const ACCOUNT_PAGE = /\/app\/account-details\/([^/?#]+)/;

/** The account an upload on an account page syncs: only the one it shows. */
export function selectAccountPageAccounts(accounts: Record<string, unknown>[], url: string): Record<string, unknown>[] {
  const accountId = ACCOUNT_PAGE.exec(url)?.[1];
  return accounts.filter((account) => account.accountId === accountId);
}

/**
 * The site's own nested cards: their corner radius, a hairline border drawn
 * with a clipped gradient in dark mode, and buttons that invert there. The
 * `--mu-ws-*` colors are in `ui/theme.ts` and follow the site's appearance.
 *
 * `overflow: visible`, because the grid cell the card sits in limits its height
 * and would cut the button off.
 */
const CARD_CSS = `
  #${CONTAINER_ID} {
    background-color: var(--mu-ws-card-bg, rgb(249, 249, 249)) !important;
    background-image: var(--mu-ws-card-bg-image, none) !important;
    background-clip: padding-box, border-box !important;
    background-origin: padding-box, border-box !important;
    overflow: visible !important;
    color: var(--mu-text-primary, rgb(50, 48, 47));
  }
  #${CONTAINER_ID} #wealthsimple-ui-header { margin-bottom: 12px !important; }
  #${CONTAINER_ID} #wealthsimple-uploader-title { color: var(--mu-text-primary, rgb(50, 48, 47)) !important; }
  #${CONTAINER_ID} #wealthsimple-uploader-subtitle,
  #${CONTAINER_ID} #wealthsimple-settings-button { color: var(--mu-text-secondary, #666) !important; }
  #${CONTAINER_ID} #wealthsimple-settings-button:hover { background-color: var(--mu-hover-bg, #f0f0f0) !important; }
  #${CONTAINER_ID} #generic-connection-status {
    flex-direction: column; flex-wrap: nowrap; gap: 4px !important;
    background-color: var(--mu-ws-surface-bg, #ffffff) !important;
    border-color: var(--mu-ws-surface-border, #eeeeee) !important; border-radius: 12px !important;
  }
  #${CONTAINER_ID} #generic-connection-status > div > span { display: none; }
  #${CONTAINER_ID} #generic-upload-button-container { min-height: 42px; }
  #${CONTAINER_ID} #generic-upload-button-container button {
    background-color: var(--mu-ws-button-bg, rgb(50, 48, 47)) !important;
    color: var(--mu-ws-button-text, white) !important;
    border-radius: 12px !important; box-shadow: none !important; transform: none !important;
    font-family: inherit;
  }
  #${CONTAINER_ID} #generic-upload-button-container button:hover:not(:disabled) { opacity: 0.85; }
  #${CONTAINER_ID} #generic-upload-split-button > :first-child { border-radius: 12px 4px 4px 12px !important; }
  #${CONTAINER_ID} #generic-upload-split-button > :last-child { border-radius: 4px 12px 12px 4px !important; }
  #${CONTAINER_ID} #generic-auth-waiting-message {
    background-color: var(--mu-warning-bg, #fff3cd) !important;
    color: var(--mu-warning-text, #856404) !important;
    border-color: var(--mu-warning-border, #ffeaa7) !important;
  }
  #${CONTAINER_ID} #generic-auth-help-text { color: var(--mu-text-secondary, #666) !important; }
`;

/**
 * Class names on the site are hashes that change with its releases, so the card
 * is placed relative to elements with a stable label, test ID or picture.
 */
const injectionPoint: IntegrationInjectionPoint = {
  selectors: [
    // Dashboard: on top of the holdings card, found by its Holdings/Watchlist toggle
    { selector: '[role="radiogroup"][aria-label="Holdings or watchlist"]', insertMethod: 'prepend', ancestorLevels: 5 },
    // Same card in layouts without the toggle
    { selector: '[data-testid="holdings-dashboard-link"]', insertMethod: 'prepend', ancestorLevels: 5 },
    // Account page: above the block of quick actions
    { selector: 'button[aria-label="Add money"]', insertMethod: 'insertBefore', ancestorLevels: 2 },
    // Same block, for accounts that offer transfers but no deposits
    { selector: 'button[aria-label="Transfer money"]', insertMethod: 'insertBefore', ancestorLevels: 2 },
    // Credit card page, which has neither action: above the button that shows the card in a wallet
    { selector: 'button:has(img[src*="/credit-card-wallet"])', insertMethod: 'insertBefore' },
    // Same button in older layouts, which labelled it
    { selector: 'button[aria-label="View card details"]', insertMethod: 'insertBefore' },
    // Older layouts
    { selector: '.kOjAGq', insertMethod: 'prepend', last: true },
    { selector: '.bZQXKE', insertMethod: 'prepend' },
  ],
  isSPA: true,
  restoreWhenRemoved: true,
  pageModes: [
    {
      id: 'account',
      urlPattern: ACCOUNT_PAGE,
      uiType: 'single-account',
      uploadLabel: 'Sync to Monarch',
      selectAccounts: selectAccountPageAccounts,
    },
    // Any other page that has one of the elements above
    { id: 'home', urlPattern: /.*/, uiType: 'all-accounts', uploadLabel: 'Sync All to Monarch' },
  ],
  appPagePatterns: [/^\/app/],
  skipPatterns: [],
  containerId: CONTAINER_ID,
  containerStyle: {
    border: '1px solid var(--mu-ws-card-border-color, rgb(255, 255, 255))',
    borderRadius: 'var(--mint-card-nested-radius, 16px)',
    boxShadow: 'var(--mu-ws-card-shadow, rgba(0, 0, 0, 0.05) 0px 8px 24px)',
    padding: '16px',
    margin: '0 0 12px 0',
    maxWidth: 'none',
    fontFamily: '"Wealthsimple Sans", sans-serif',
  },
  customCss: CARD_CSS,
};

export default injectionPoint;
