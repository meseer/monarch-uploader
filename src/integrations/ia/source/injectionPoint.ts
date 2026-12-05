import type { IntegrationInjectionPoint } from '../../types';

/** The blue used by both iA sites for links, headings and actions. */
const IA_BLUE = '#064DD9';

/**
 * The uploader appears in three places. The generic UI matches page modes
 * against `location.hash || location.pathname` (never the host), so every
 * pattern is a path pattern, and none contains a person, contract or account
 * number.
 *
 * - clients.ia.ca: a card in the right column, styled like its white panels.
 * - Portal (dashboard and balance pages): a slim bar at the top of `#content`.
 *   The left navigation is only 228px wide and collapses on small screens, so
 *   it is too tight for the card; the bar stays visible and keeps the menu
 *   untouched.
 */
const injectionPoint: IntegrationInjectionPoint = {
  selectors: [],
  isSPA: true,
  pageModes: [
    {
      // clients.ia.ca home (React SPA, hashed class names: only the
      // `data-analytics-scope` attribute is stable).
      id: 'clients-home',
      urlPattern: /^\/?$/,
      uiType: 'all-accounts',
      selectors: [
        { selector: 'section[data-analytics-scope="Home,ShortcutsBox"]', insertMethod: 'insertBefore' },
      ],
      layout: 'compact',
      containerStyle: {
        border: 'none',
        padding: '14px 16px',
        margin: '0 0 16px 0',
        maxWidth: 'none',
        fontFamily: '"Open Sans", "Helvetica Neue", Helvetica, Arial, sans-serif',
        buttonColor: IA_BLUE,
      },
    },
    {
      id: 'portal-dashboard',
      urlPattern: /\/RCMWPV18\/Participant\/\d+\/\d+\/TableauBord\/?$/i,
      uiType: 'all-accounts',
      selectors: [{ selector: '#content', insertMethod: 'prepend' }],
      layout: 'bar',
      containerStyle: {
        border: 'none',
        borderLeft: `4px solid ${IA_BLUE}`,
        padding: '10px 16px',
        margin: '0 0 20px 0',
        maxWidth: 'none',
        fontFamily: '"Open Sans", Arial, sans-serif',
        buttonColor: IA_BLUE,
      },
    },
    {
      // Portal balance page (both the summary and the detailed variant).
      id: 'portal-balance',
      urlPattern: /\/RCMWPV18\/Participant\/\d+\/\d+\/[A-Za-z]+\/\d+\/Solde\/?$/i,
      uiType: 'all-accounts',
      selectors: [{ selector: '#content', insertMethod: 'prepend' }],
      layout: 'bar',
      containerStyle: {
        border: 'none',
        borderLeft: `4px solid ${IA_BLUE}`,
        padding: '10px 16px',
        margin: '0 0 20px 0',
        maxWidth: 'none',
        fontFamily: '"Open Sans", Arial, sans-serif',
        buttonColor: IA_BLUE,
      },
    },
  ],
  appPagePatterns: [/^\/?$/, /\/RCMWPV18\/Participant\//i],
  skipPatterns: [/authorize-callback/i, /log-?off/i, /log-?out/i, /deconnexion/i],
  containerId: 'monarch-uploader-ia',
  // Shared look on both sites: a flat white panel with a soft shadow. Page
  // modes add their own padding, font and accent.
  containerStyle: {
    background: '#ffffff',
    borderRadius: '4px',
    boxShadow: '0 2px 6px rgba(0, 0, 0, 0.06)',
  },
};

export default injectionPoint;
