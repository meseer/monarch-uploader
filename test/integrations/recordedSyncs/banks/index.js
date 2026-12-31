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
