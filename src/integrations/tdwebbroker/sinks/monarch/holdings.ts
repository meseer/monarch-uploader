/**
 * TD WebBroker positions → Monarch holdings.
 *
 * Positions sync as their real securities (quantity and average cost); the
 * account's cash syncs as a holding of Monarch's currency security for the
 * account's side (`CUR:CAD` or `CUR:USD`), like Wealthsimple. The first time
 * a security is seen, the user picks its Monarch security; the choice is kept
 * in the account's holdings mappings.
 *
 * Discovery had no position to look at (plan Q2), so fields are read from
 * several likely names, and a record without a usable key or quantity is
 * skipped and logged rather than guessed.
 *
 * @module integrations/tdwebbroker/sinks/monarch/holdings
 */

import { debugLog } from '../../../../core/utils';
import accountService from '../../../../services/common/accountService';
import { MONARCH_CASH_SECURITY_IDS } from '../../../../services/common/holdingsSync';
import { showMonarchSecuritySelector } from '../../../../ui/components/securitySelector';
import type { HoldingsSyncHooks } from '../../../types';
import type { TdApiClient } from '../../source/api';
import { normalizePosition, type TdPosition } from '../../source/positions';

const INTEGRATION_ID = 'tdwebbroker';

/**
 * Cash as a position of Monarch's currency security.
 *
 * @param currency - `CAD` or `USD`
 * @param amount - Cash balance in that currency
 * @returns Cash position
 */
export function cashPosition(currency: string, amount: number): TdPosition {
  const symbol = `CUR:${currency}`;
  return {
    kind: 'cash',
    key: `cash-${currency.toLowerCase()}`,
    symbol,
    quantity: amount,
    averageCost: 1,
    currency,
    security: { symbol, description: `${currency} cash`, listingMarket: '' },
  };
}

/**
 * Fetch an account's positions, cash included.
 *
 * @param api - TD client
 * @param accountId - Account number
 * @returns Positions; cash is always present so removed securities are detected
 */
export async function fetchTdPositions(api: unknown, accountId: string): Promise<Record<string, unknown>[]> {
  const client = api as TdApiClient;
  const snapshot = await client.getPositions(accountId);
  const positions: TdPosition[] = [];
  for (const record of snapshot.records) {
    const position = normalizePosition(record, snapshot.currency);
    if (position) positions.push(position);
    else debugLog('[TD WebBroker] Position skipped: no security key or quantity. Keys:', Object.keys(record));
  }
  const cash = snapshot.cashBalance ?? (await client.getBalanceSnapshot(accountId)).cashBalance ?? 0;
  if (MONARCH_CASH_SECURITY_IDS[snapshot.currency]) {
    positions.push(cashPosition(snapshot.currency, cash));
  }
  return positions;
}

/**
 * Monarch security for a position: Monarch's currency security for cash,
 * otherwise the stored mapping, otherwise the user's pick.
 *
 * @param accountId - Account number
 * @param position - Normalized position
 * @returns Monarch security id, or null when the user cancels
 */
export async function resolveTdSecurity(accountId: string, position: TdPosition): Promise<string | null> {
  if (position.kind === 'cash') return MONARCH_CASH_SECURITY_IDS[position.currency] ?? null;
  const existing = accountService.getHoldingMapping(INTEGRATION_ID, accountId, position.key);
  if (existing?.securityId) return existing.securityId;
  const selected = await new Promise<Record<string, unknown> | null>((resolve, reject) => {
    showMonarchSecuritySelector(position, resolve as (result: unknown) => void, {
      sourceLabel: 'TD Direct Investing',
    }).catch(reject);
  });
  return selected ? String(selected.id) : null;
}

/** Holdings hooks for the shared holdings orchestrator. */
export const holdingsHooks: HoldingsSyncHooks = {
  getPositionKey: (position) => (position as TdPosition).key || undefined,
  getDisplaySymbol: (position) => (position as TdPosition).symbol || null,
  getQuantity: (position) => Math.abs((position as TdPosition).quantity || 0),
  buildHoldingUpdate: (position) => {
    const p = position as TdPosition;
    const update: Record<string, unknown> = { quantity: p.quantity };
    if (p.averageCost !== null) update.costBasis = p.averageCost;
    if (p.kind === 'cash') update.securityType = 'cash';
    return update;
  },
  resolveSecurityMapping: (accountId, position) => resolveTdSecurity(accountId, position as TdPosition),
  getTickerForAutoRepair: (position) => (position as TdPosition).symbol || null,
};
