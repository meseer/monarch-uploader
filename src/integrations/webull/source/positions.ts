/**
 * Reads Webull Canada positions from `assets/summary`.
 *
 * @module integrations/webull/source/positions
 */

import type { WebullRawPosition } from './types';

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
export function toNumber(value: unknown): number | null {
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
