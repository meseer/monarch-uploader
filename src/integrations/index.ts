/**
 * Integration Modules — Build-time Barrel
 *
 * Imports all available integration modules and exports them as an array.
 * In the future, build-time configuration (e.g., Vite `define`)
 * can select which integrations to include in the bundle.
 *
 * @module integrations
 */

import type { IntegrationModule } from './types';
import * as canadalife from './canadalife';
import * as ia from './ia';
import * as mbna from './mbna';
import * as neo from './neo';
import * as pcfinancial from './pcfinancial';
import * as questrade from './questrade';
import * as rogersbank from './rogersbank';
import * as tdwebbroker from './tdwebbroker';
import * as webull from './webull';

/* eslint-disable no-underscore-dangle */
declare const __ENABLED_INTEGRATIONS__: string[] | undefined;
/* eslint-enable no-underscore-dangle */

/**
 * All integration modules keyed by ID.
 * As existing integrations are migrated to the module architecture,
 * they will be added here.
 */
const ALL: Record<string, IntegrationModule> = {
  canadalife: canadalife as unknown as IntegrationModule,
  ia: ia as unknown as IntegrationModule,
  mbna: mbna as unknown as IntegrationModule,
  neo: neo as unknown as IntegrationModule,
  pcfinancial: pcfinancial as unknown as IntegrationModule,
  questrade: questrade as unknown as IntegrationModule,
  rogersbank: rogersbank as unknown as IntegrationModule,
  tdwebbroker: tdwebbroker as unknown as IntegrationModule,
  webull: webull as unknown as IntegrationModule,
  // Future: wealthsimple
};

/**
 * Build-time integration selection.
 * When __ENABLED_INTEGRATIONS__ is defined at build time (e.g. via Vite `define`),
 * only the specified integrations are bundled. Otherwise, all are included.
 */
const enabled: string[] | 'all' = typeof __ENABLED_INTEGRATIONS__ !== 'undefined'
  ? __ENABLED_INTEGRATIONS__
  : 'all';

export const AVAILABLE_INTEGRATIONS: IntegrationModule[] = enabled === 'all'
  ? Object.values(ALL)
  : (enabled as string[]).map((id) => ALL[id]).filter(Boolean);
