/**
 * Rogers Bank UI Injection Point Configuration
 *
 * Rogers Bank's self-serve site is a path-routed SPA. The uploader card goes
 * at the end of the Mastercard section on the landing and account pages.
 *
 * @module integrations/rogersbank/source/injectionPoint
 */

import type { IntegrationInjectionPoint } from '../../types';

const injectionPoint: IntegrationInjectionPoint = {
  selectors: [],

  isSPA: true,

  pageModes: [
    {
      id: 'dashboard',
      urlPattern: /^\/(?:home|dashboard|accounts?\/?)?$|master-card/,
      uiType: 'single-account',
      selectors: [
        { selector: 'section[aria-labelledby="master-card-section"]', insertMethod: 'append' },
      ],
    },
  ],

  appPagePatterns: [/^\/(?:home|dashboard|accounts?\/?)?$/, /master-card/],

  skipPatterns: [],

  containerId: 'rogersbank-balance-uploader-container',

  // Matches the Mastercard card above it (`main-card`'s white panel): no
  // border, 15px corners, the site's soft drop shadow and its Tailwind font
  // stack. The button uses the red of the "Redeem rewards" button.
  containerStyle: {
    background: '#FFFFFF',
    border: 'none',
    borderRadius: '15px',
    boxShadow: '0 10px 20px rgba(73, 72, 72, 0.15)',
    padding: '20px',
    margin: '20px 0',
    maxWidth: '380px',
    fontFamily: 'ui-sans-serif, system-ui, sans-serif',
    buttonColor: '#DA291C',
  },
};

export default injectionPoint;
