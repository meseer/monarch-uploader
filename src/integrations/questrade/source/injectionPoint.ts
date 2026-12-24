import type { IntegrationInjectionPoint } from '../../types';

/** The green of the site's primary buttons. */
export const QUESTRADE_GREEN = '#227c20';

const CONTAINER_ID = 'monarch-uploader-questrade';

/** An account page carries the account's UUID, which is its API key. */
const ACCOUNT_PAGE = /^\/investing\/summary\/accounts\/([^/?#]+)/;

/**
 * The account an upload on an account page syncs: only the one it shows.
 *
 * @param accounts - Discovered accounts
 * @param url - `location.pathname`
 * @returns The page's account, or an empty list when it is not among them
 */
export function selectAccountPageAccounts(
  accounts: Record<string, unknown>[],
  url: string,
): Record<string, unknown>[] {
  const accountId = ACCOUNT_PAGE.exec(url)?.[1];
  return accounts.filter((account) => account.accountId === accountId);
}

/**
 * The site's look: dark headings, a tinted panel, and full-width pill buttons
 * without a shadow. `--ads-*` are the site's own design tokens.
 */
const CARD_CSS = `
  #${CONTAINER_ID} #questrade-ui-header { align-items: flex-start !important; margin-bottom: 0 !important; }
  #${CONTAINER_ID} #questrade-ui-header > div { flex: 1; min-width: 0; }
  #${CONTAINER_ID} #questrade-uploader-title {
    color: var(--mu-text-primary, #262d33) !important; font-weight: 700 !important; line-height: 24px;
  }
  #${CONTAINER_ID} #questrade-uploader-subtitle {
    color: var(--mu-text-secondary, #5e6d83) !important; font-weight: 400 !important; line-height: 18px;
  }
  #${CONTAINER_ID} #questrade-settings-button {
    margin-left: auto; font-size: 16px !important; border-radius: 1000px !important;
  }
  #${CONTAINER_ID} #generic-connection-status {
    flex-direction: column; gap: 6px !important; margin: 12px 0 16px !important; padding: 12px 14px !important;
    background-color: var(--mu-bg-secondary, #f7f9fb) !important;
    border-color: var(--mu-border-light, #e6ebf1) !important; border-radius: 8px !important; line-height: 18px;
  }
  #${CONTAINER_ID} #generic-connection-status > div { font-weight: 600 !important; }
  #${CONTAINER_ID} #generic-connection-status > [data-connected="true"],
  #${CONTAINER_ID} #generic-connection-status > [data-connected="true"] > span {
    color: var(--ads-color-primary-500, ${QUESTRADE_GREEN}) !important;
  }
  #${CONTAINER_ID} #generic-upload-button-container { margin: 0 !important; }
  #${CONTAINER_ID} #generic-upload-button {
    width: 100%; min-height: 36px; margin: 0 !important; padding: 6px 20px !important;
    border-radius: 1000px !important; box-shadow: none !important; transform: none !important;
    font-family: inherit; font-weight: 600 !important; line-height: 22px;
  }
  #${CONTAINER_ID} #generic-upload-button:hover:not(:disabled) {
    background-color: var(--ads-color-primary-600, #217024) !important;
  }
  #${CONTAINER_ID} #generic-upload-button:active:not(:disabled) {
    background-color: var(--ads-color-primary-700, #1c5f1f) !important;
  }
`;

/**
 * The site renders inside nested open shadow roots (`investing-shell-root` >
 * `trading-root`). The uploader is a card in the right column. It goes before
 * the site's own components, not inside them: the site hides them when empty.
 */
const injectionPoint: IntegrationInjectionPoint = {
  selectors: [],
  isSPA: true,
  shadowDom: true,
  pageModes: [
    {
      id: 'home',
      urlPattern: /^\/investing\/summary\/?$/,
      uiType: 'all-accounts',
      selectors: [
        { selector: 'app-content-cards-container[placement="home_sidebar"].d-lg-block', insertMethod: 'insertBefore' },
        { selector: 'app-content-cards-container[placement="home_sidebar"]', insertMethod: 'insertBefore' },
      ],
    },
    {
      id: 'account',
      urlPattern: ACCOUNT_PAGE,
      uiType: 'single-account',
      selectAccounts: selectAccountPageAccounts,
      selectors: [
        { selector: 'app-general-account-sidebar', insertMethod: 'insertBefore' },
      ],
    },
  ],
  appPagePatterns: [/^\/investing\/summary/],
  skipPatterns: [/login/i, /logout/i],
  containerId: CONTAINER_ID,
  // Matches the site's cards: white, blue-grey hairline, 12px corners
  containerStyle: {
    background: 'var(--mu-bg-primary, #ffffff)',
    border: '1px solid var(--mu-border, #ced6e2)',
    borderRadius: '12px',
    boxShadow: 'none',
    padding: '16px 20px',
    margin: '0 0 16px 0',
    maxWidth: 'none',
    fontFamily: '"Open Sans", QuestradeSans, "Helvetica Neue", Arial, sans-serif',
    buttonColor: QUESTRADE_GREEN,
  },
  customCss: CARD_CSS,
};

export default injectionPoint;
