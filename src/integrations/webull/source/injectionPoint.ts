/**
 * UI injection point for Webull Canada (`https://www.webull.ca/center/`).
 *
 * Injects an inline card right above the My Account summary card inside the
 * right-hand content pane. The selector locates the content pane structurally
 * relative to the sidebar link (`a[href="/center/"]`), avoiding JSS-generated
 * class names.
 *
 * @module integrations/webull/source/injectionPoint
 */

import type { IntegrationInjectionPoint } from '../../types';

/** Webull Canada's primary blue for actions and links. */
export const WEBULL_BLUE = '#0D71FF';

const injectionPoint: IntegrationInjectionPoint = {
  selectors: [],
  isSPA: true,
  pageModes: [
    {
      id: 'center',
      urlPattern: /^\/center\/?$/,
      uiType: 'all-accounts',
      selectors: [
        { selector: '#app div:has(> ul > li > a[href="/center/"]) + div', insertMethod: 'prepend' },
        { selector: '#app', insertMethod: 'prepend' },
      ],
      layout: 'bar',
    },
  ],
  appPagePatterns: [/^\/center\/?$/],
  skipPatterns: [/login/i, /signin/i, /register/i, /modify-personal-data/i],
  containerId: 'monarch-uploader-webull',
  containerStyle: {
    background: '#ffffff',
    border: '1px solid #e6e8ec',
    borderRadius: '8px',
    boxShadow: 'none',
    padding: '16px 20px',
    margin: '0 0 20px 0',
    maxWidth: '880px',
    buttonColor: WEBULL_BLUE,
  },
};

export default injectionPoint;
