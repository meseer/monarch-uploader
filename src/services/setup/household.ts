/**
 * Household
 * Whether a setup belongs to the Monarch household that is signed in here
 */

import { getFilteredAccounts } from '../../api/monarchAccounts';
import type { Contents } from './setupParts';

/**
 * A setup names Monarch accounts, and they only exist in one household. One
 * known account is enough: others can have been deleted in Monarch since.
 * @throws When Monarch can't be reached or nobody is signed in there
 */
export async function isFromThisHousehold(accounts: Contents[]): Promise<boolean> {
  const mapped = accounts
    .map(({ monarchAccount }) => (monarchAccount as { id?: string } | null | undefined)?.id)
    .filter((id) => id !== undefined);
  if (mapped.length === 0) return true;
  const known = new Set((await getFilteredAccounts({})).map(({ id }) => id));
  return mapped.some((id) => known.has(id));
}
