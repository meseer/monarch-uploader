/**
 * Webull Canada positions + multi-currency cash → Monarch holdings.
 *
 * Equity/ETF positions from `assets/summary` sync as their securities (quantity
 * and average cost); CAD and USD cash balances from `capital.currencyCapital`
 * sync as Monarch currency securities (`CUR:CAD`, `CUR:USD`).
 *
 * @module integrations/webull/sinks/monarch/holdings
 */

import { debugLog } from '../../../../core/utils';
import accountService from '../../../../services/common/accountService';
import { MONARCH_CASH_SECURITY_IDS } from '../../../../services/common/holdingsSync';
import { showMonarchSecuritySelector } from '../../../../ui/components/securitySelector';
import type { HoldingsSyncHooks } from '../../../types';
import type { WebullApiClient } from '../../source/api';
import type { WebullCurrencyCapital } from '../../source/types';
import { normalizePosition, toNumber, type WebullPosition } from '../../source/positions';

const INTEGRATION_ID = 'webull';

/**
 * Build a cash position for Monarch's currency security (`CUR:CAD` or `CUR:USD`).
 *
 * @param currency - `CAD` or `USD`
 * @param amount - Cash balance in that currency
 * @returns Cash position
 */
export function cashPosition(currency: string, amount: number): WebullPosition {
  const code = currency.toUpperCase();
  const symbol = `CUR:${code}`;
  return {
    kind: 'cash',
    key: `cash-${code.toLowerCase()}`,
    symbol,
    quantity: amount,
    averageCost: 1,
    currency: code,
    security: { symbol, description: `${code} cash`, listingMarket: '' },
  };
}

/**
 * Fetch an account's positions and CAD/USD cash balances for the holdings sync.
 *
 * @param api - Webull API client
 * @param accountId - Account number
 * @returns Normalized positions including cash
 */
export async function fetchWebullPositions(api: unknown, accountId: string): Promise<Record<string, unknown>[]> {
  const client = api as WebullApiClient;
  const snapshot = await client.getPositions(accountId);
  const positions: WebullPosition[] = [];

  for (const raw of snapshot.positions) {
    const pos = normalizePosition(raw);
    if (pos) positions.push(pos);
    else debugLog('[Webull] Position skipped: missing key or quantity.');
  }

  let hasCadCash = false;
  for (const entry of snapshot.currencyCapital as WebullCurrencyCapital[]) {
    const currency = String(entry.currency || '')
      .trim()
      .toUpperCase();
    if (!MONARCH_CASH_SECURITY_IDS[currency]) continue;
    const cash = toNumber(entry.totalCash) ?? 0;
    if (currency === 'CAD') hasCadCash = true;
    // Always include CAD cash (so zero-position accounts still sync cleanly);
    // include USD cash when non-zero.
    if (currency === 'CAD' || cash !== 0) {
      positions.push(cashPosition(currency, cash));
    }
  }
  if (!hasCadCash) {
    positions.push(cashPosition('CAD', 0));
  }

  return positions;
}

/**
 * Resolve a Webull position to its Monarch security ID.
 *
 * @param accountId - Account number
 * @param position - Normalized position
 * @returns Monarch security ID, or null if the user cancels selection
 */
export async function resolveWebullSecurity(accountId: string, position: WebullPosition): Promise<string | null> {
  if (position.kind === 'cash') {
    return MONARCH_CASH_SECURITY_IDS[position.currency] ?? null;
  }
  const existing = accountService.getHoldingMapping(INTEGRATION_ID, accountId, position.key);
  if (existing?.securityId) return existing.securityId;
  const selected = await new Promise<Record<string, unknown> | null>((resolve, reject) => {
    showMonarchSecuritySelector(position, resolve as (result: unknown) => void, { sourceLabel: 'Webull Canada' }).catch(
      reject,
    );
  });
  return selected ? String(selected.id) : null;
}

/** Holdings hooks for the shared holdings orchestrator. */
export const holdingsHooks: HoldingsSyncHooks = {
  getPositionKey: (position) => (position as WebullPosition).key || undefined,
  getDisplaySymbol: (position) => (position as WebullPosition).symbol || null,
  getQuantity: (position) => Math.abs((position as WebullPosition).quantity || 0),
  buildHoldingUpdate: (position) => {
    const p = position as WebullPosition;
    const update: Record<string, unknown> = { quantity: p.quantity };
    if (p.averageCost !== null) update.costBasis = p.averageCost;
    if (p.kind === 'cash') update.securityType = 'cash';
    return update;
  },
  resolveSecurityMapping: (accountId, position) => resolveWebullSecurity(accountId, position as WebullPosition),
  getTickerForAutoRepair: (position) => (position as WebullPosition).symbol || null,
};
