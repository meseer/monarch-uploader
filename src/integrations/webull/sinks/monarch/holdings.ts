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
import type { WebullCurrencyCapital, WebullRawPosition } from '../../source/types';

const INTEGRATION_ID = 'webull';

/** Normalized Webull position for the shared holdings orchestrator. */
export interface WebullPosition extends Record<string, unknown> {
  kind: 'security' | 'cash';
  /** Mapping key: Webull tickerId (or symbol fallback), or `cash-cad` / `cash-usd`. */
  key: string;
  symbol: string;
  quantity: number;
  averageCost: number | null;
  currency: string;
  security: { symbol: string; description: string; listingMarket: string };
}

/** Parse a finite number from a numeric string or number. */
function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Normalize one raw Webull position from `assets/summary`.
 *
 * @param record - Raw position entry
 * @returns Normalized position, or null when key or quantity is missing
 */
export function normalizePosition(record: WebullRawPosition): WebullPosition | null {
  const item = record.items?.[0];
  const ticker = item?.ticker ?? record.ticker;
  const symbol = String(ticker?.symbol || item?.symbol || record.symbol || '')
    .trim()
    .toUpperCase();
  const tickerId = ticker?.tickerId ?? item?.tickerId;
  const key = tickerId !== undefined && tickerId !== null && String(tickerId).trim() ? String(tickerId).trim() : symbol;
  const quantity = toNumber(record.quantity ?? item?.quantity);
  if (!key || quantity === null) return null;

  const currency = String(record.currency || item?.currency || ticker?.currencyCode || 'CAD')
    .trim()
    .toUpperCase();
  const description = String(ticker?.name || ticker?.tinyName || symbol).trim();
  const listingMarket = String(ticker?.disExchangeCode || ticker?.exchangeCode || '').trim();
  const averageCost = toNumber(record.costPrice ?? item?.costPrice);

  return {
    kind: 'security',
    key,
    symbol: symbol || key,
    quantity,
    averageCost,
    currency,
    security: { symbol: symbol || key, description, listingMarket },
  };
}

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
