import type { IntegrationInjectionPoint } from '../../types';

/** The red of the site's logo and primary buttons. */
export const CANADA_LIFE_RED = '#a20a29';

const CONTAINER_ID = 'monarch-uploader-canadalife';

/** The site's own font tokens, with the fonts they resolve to as fallback */
const BASE_FONT = 'var(--n-theme-font-family-base, "Source Sans Pro", sans-serif)';
const DISPLAY_FONT = 'var(--n-theme-font-family-display, "NEST Foco Patch", Foco, "Source Sans Pro", sans-serif)';

/**
 * The site's look: Foco headings, square full-width buttons without a shadow,
 * red for the main action and outlined for the second one.
 */
const CARD_CSS = `
  #${CONTAINER_ID} #canadalife-uploader-title { font-family: ${DISPLAY_FONT}; }
  #${CONTAINER_ID} #generic-connection-status { font-family: ${BASE_FONT}; }
  #${CONTAINER_ID} button { font-family: ${BASE_FONT}; }
  #${CONTAINER_ID} #generic-upload-button, #${CONTAINER_ID} #generic-upload-from-date-button {
    display: block; width: 100%; box-sizing: border-box; min-height: 44px; margin: 4px 0 !important;
    border-radius: 0 !important; box-shadow: none !important; transform: none !important;
    font-size: 16px !important; font-weight: 600 !important;
  }
  #${CONTAINER_ID} #generic-upload-from-date-button {
    background-color: var(--mu-bg-primary, #ffffff) !important;
    border: 1px solid var(--mu-text-primary, #36362f) !important; color: ${CANADA_LIFE_RED} !important;
  }
`;

const injectionPoint: IntegrationInjectionPoint = {
  selectors: [{ selector: '.ims-navigation', insertMethod: 'append' }],
  isSPA: true,
  // Not for shadow roots here, but for what comes with it: the card appears as
  // soon as the navigation does, also after login, and returns when it is re-rendered.
  shadowDom: true,
  pageModes: [
    // The path is only visible to the pattern when the URL has no hash
    { id: 'portal', urlPattern: /^(\/s\/|#)/, uiType: 'all-accounts' },
  ],
  appPagePatterns: [/^\/s\//],
  skipPatterns: [],
  containerId: CONTAINER_ID,
  containerStyle: {
    background: 'var(--mu-bg-secondary, #f8f9fa)',
    border: '1px solid var(--mu-border, #e0e0e0)',
    borderRadius: '6px',
    boxShadow: 'none',
    margin: '10px 0',
    maxWidth: 'none',
    fontFamily: BASE_FONT,
    buttonColor: CANADA_LIFE_RED,
  },
  customCss: CARD_CSS,
};

export default injectionPoint;
