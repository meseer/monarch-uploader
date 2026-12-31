/**
 * Monarch Holdings
 * What Monarch lists in an investment account that this script does not sync
 */

import monarchApi from '../../api/monarch';
import { toDecimal, type Holdings, type Position, type Security } from '../../integrations/accountFacts';
import { cashPosition, readHoldings, toPosition } from '../../integrations/holdingFacts';
import type { MonarchAccountFacts } from './monarchAccounts';

const SECURITY_TYPES: Record<string, Security['type']> = {
  bond: 'bond',
  cryptocurrency: 'crypto',
  derivative: 'option',
  equity: 'stock',
  etf: 'etf',
  fixed_income: 'bond',
  'mutual fund': 'fund',
  mutual_fund: 'fund',
};
const CASH = /^CUR:([A-Z]{3})$/;

type Node = Awaited<ReturnType<typeof monarchApi.getHoldings>>['aggregateHoldings']['edges'][number]['node'];

/** Monarch adds up all values as they are, so they are in the account's currency for it. Only cash says its own. */
function readNode({ quantity, totalValue, security, holdings }: Node, currency: string): Position | null {
  const listed = holdings?.[0];
  const symbol = security?.ticker ?? listed?.ticker;
  const type = security?.type ?? listed?.type;
  const count = toDecimal(quantity);
  const cash = CASH.exec(symbol ?? '')?.[1] ?? (type === 'cash' ? currency : undefined);
  if (cash) return count ? cashPosition(cash, count) : null;
  return toPosition({
    type: SECURITY_TYPES[type ?? ''],
    id: security?.id,
    symbol,
    name: security?.name ?? listed?.name,
    quantity,
    currency,
    value: totalValue,
  });
}

/** @returns undefined for an account that has none in Monarch, and null when Monarch did not answer */
export async function readMonarchHoldings({
  id,
  type,
  currency,
  isOnlyInMonarch,
}: MonarchAccountFacts): Promise<Holdings | undefined | null> {
  if (type !== 'investment' || !isOnlyInMonarch) return undefined;
  let isAnswered = false;
  const holdings = await readHoldings(async () => {
    const { aggregateHoldings } = await monarchApi.getHoldings([id]);
    isAnswered = true;
    const positions = aggregateHoldings.edges.map(({ node }) => readNode(node, currency));
    // An account that only has a balance there
    return positions.length > 0 ? positions : null;
  });
  return holdings ?? (isAnswered ? undefined : null);
}
