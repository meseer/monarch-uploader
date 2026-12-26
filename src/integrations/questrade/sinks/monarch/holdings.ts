/**
 * Questrade positions → Monarch holdings.
 *
 * The first time a security is seen, the user picks its Monarch security; the
 * choice is kept in the account's holdings mappings, keyed by security UUID.
 *
 * @module integrations/questrade/sinks/monarch/holdings
 */

import accountService from '../../../../services/common/accountService';
import { showMonarchSecuritySelector } from '../../../../ui/components/securitySelector';
import type { HoldingsSyncHooks } from '../../../types';

interface QuestradePosition extends Record<string, unknown> {
  securityUuid?: string;
  openQuantity?: number;
  averagePrice?: number;
  security?: { symbol?: string };
}

const symbolOf = (position: unknown): string | null => (position as QuestradePosition).security?.symbol || null;
const keyOf = (position: unknown): string | undefined => (position as QuestradePosition).securityUuid || undefined;

async function resolveSecurity(accountId: string, position: Record<string, unknown>): Promise<string | null> {
  const key = keyOf(position);
  if (!key) throw new Error('Questrade position has no security ID');
  const existing = accountService.getHoldingMapping('questrade', accountId, key);
  if (existing?.securityId) return existing.securityId;

  const selected = await new Promise<Record<string, unknown> | null>((resolve, reject) => {
    showMonarchSecuritySelector(position, resolve as (result: unknown) => void, { sourceLabel: 'Questrade' }).catch(
      reject,
    );
  });
  return selected ? String(selected.id) : null;
}

/** Holdings hooks for the shared holdings orchestrator. */
export const holdingsHooks: HoldingsSyncHooks = {
  getPositionKey: keyOf,
  getDisplaySymbol: symbolOf,
  getQuantity: (position) => (position as QuestradePosition).openQuantity || 0,
  buildHoldingUpdate: (position) => ({
    quantity: (position as QuestradePosition).openQuantity || 0,
    costBasis: (position as QuestradePosition).averagePrice || 0,
  }),
  resolveSecurityMapping: resolveSecurity,
  getTickerForAutoRepair: symbolOf,
  getAutoRepairSourceId: (position) => keyOf(position) ?? null,
};
