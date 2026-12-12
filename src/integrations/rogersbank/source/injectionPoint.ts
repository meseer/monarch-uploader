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

  containerStyle: {
    maxWidth: '380px',
    buttonColor: '#DA291C',
  },
};

export default injectionPoint;
