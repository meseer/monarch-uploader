import canadalife from './canadalife';
import ia from './ia';
import mbna from './mbna';
import neo from './neo';
import pcfinancial from './pcfinancial';
import questrade from './questrade';
import rogersbank from './rogersbank';
import tdwebbroker from './tdwebbroker';
import wealthsimple from './wealthsimple';
import webull from './webull';

/** By the name of their records */
export const BANKS = {
  canadalife,
  ia,
  mbna,
  neo,
  pcfinancial,
  questrade,
  rogersbank,
  tdwebbroker,
  ...wealthsimple,
  webull,
};

/**
 * What one sync still asks for more than once, in the first and in the second sync.
 * It is what is left to fix (ADR-021): entries go away, and none may be added.
 */
export const ALREADY_ASKED = {
  canadalife: [
    ['getActivityReportByPlanCode of a time (2)', 'getActivityReportByPlanCode of 2026-03-06 (2)'],
    ['getActivityReportByPlanCode of a time (2)', 'getActivityReportByPlanCode of 2026-03-10 (2)'],
  ],
  ia: [['Transaction/TelechargerExcel (2)'], ['Transaction/TelechargerExcel (2)']],
  questrade: [[], ['orders (2)', 'brokerage-accounts-balances/historical-balance (2)']],
  rogersbank: [[], ['transactions (2)']],
  tdwebbroker: [[], ['v2/accountsV2/activity/search-requests api-id-cad, dated (2)']],
  'wealthsimple-cash': [[], ['FetchIdentityHistoricalFinancials (2)']],
  'wealthsimple-investment': [[], ['FetchIdentityHistoricalFinancials (2)']],
};
