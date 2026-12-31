/**
 * What Webull's summary of an account's assets says
 *
 * @module integrations/webull/source/assets
 */

import { toNumber } from './positions';
import type { WebullAssetsSummaryResponse, WebullPositionsSnapshot } from './types';

/** Everything in the account, in CAD */
export function readTotal({ capital }: WebullAssetsSummaryResponse): number {
  const total = toNumber(capital?.netLiquidationValue);
  if (total === null) throw new Error('Webull Canada assets summary is missing netLiquidationValue.');
  return total;
}

export function readPositions({ positions, capital }: WebullAssetsSummaryResponse): WebullPositionsSnapshot {
  return {
    positions: Array.isArray(positions) ? positions : [],
    currencyCapital: Array.isArray(capital?.currencyCapital) ? capital.currencyCapital : [],
    isWhole:
      (Array.isArray(positions) || toNumber(capital?.totalMarketValue) === 0) &&
      Array.isArray(capital?.currencyCapital) &&
      capital.currencyCapital.length > 0,
  };
}
