/**
 * Upload Keys
 *
 * What this browser locks transactions with before they go to Fistful. Kept as
 * a locked part of the setup, so the user's other browsers get it with the rest.
 * It opens nothing.
 */

import { STORAGE } from '../../core/config';
import { setupStorage } from '../../core/storageAdapter';
import { getTodayLocal } from '../../core/utils';
import type { UploadKeys } from './sealedRows';

/** X-Wing's public key, and 32 bytes */
const PUBLIC_KEY = /^[0-9a-f]{2432}$/;
const TAG_SECRET = /^[0-9a-f]{64}$/;

export function isUploadKeys(value: unknown): value is UploadKeys {
  const { household, generation, publicKey, tagSecret } = (value ?? {}) as Partial<UploadKeys>;
  return (
    typeof household === 'string' &&
    typeof generation === 'number' &&
    PUBLIC_KEY.test(publicKey ?? '') &&
    TAG_SECRET.test(tagSecret ?? '')
  );
}

/** How far the history of one account in Monarch got */
export interface MigratedAccount {
  /** Whose household has it. Another one starts anew. */
  household: string;
  /** Transactions there and copied */
  total: number;
  copied: number;
  /** Everything from this day back to `until` is copied */
  started?: string;
  /** The day that comes next. It can be there in part. */
  until?: string;
  /** The day it was finished */
  finished?: string;
  /** All of it is on its way once more. Until then, `finished` says when it was the last time. */
  again?: true;
  /** Files that stayed in Monarch */
  attachments?: number;
  /** Tells whether what Monarch says about the account has changed since Fistful got it */
  facts?: string;
  /** The day of that. Only for accounts whose transactions come from Monarch. */
  followed?: string;
}

interface Stored {
  uploads?: unknown;
  /** The first month (YYYY-MM) to send of accounts without history */
  since?: string;
  /** The user has answered whether to migrate */
  isMigrationAnswered?: boolean;
  [migrated: `migrated-${string}`]: MigratedAccount | undefined;
}

const PREFIX = 'migrated-';

function read(): Stored {
  try {
    const stored = JSON.parse((setupStorage.get(STORAGE.FISTFUL_UPLOADS, null) as string | null) ?? 'null') as unknown;
    return typeof stored === 'object' && stored !== null ? (stored as Stored) : {};
  } catch {
    return {};
  }
}

const write = (stored: Stored): void => {
  setupStorage.set(STORAGE.FISTFUL_UPLOADS, JSON.stringify(stored));
};

/** null while sending transactions is off */
export function getUploadKeys(): UploadKeys | null {
  const { uploads } = read();
  return isUploadKeys(uploads) ? uploads : null;
}

/** @param uploads - null turns it off, in the user's other browsers as well. What was migrated stays known. */
export function storeUploadKeys(uploads: UploadKeys | null): void {
  const stored = read();
  delete stored.uploads;
  delete stored.since;
  write(uploads ? { ...stored, uploads, since: getTodayLocal().slice(0, 7) } : stored);
}

/** What the history from Monarch goes under */
export const MONARCH = 'monarch';

export const isMigrationAnswered = (): boolean => read().isMigrationAnswered === true;

export const answerMigration = (): void => write({ ...read(), isMigrationAnswered: true });

/** By the account's id in Monarch */
export function getMigrated(): Map<string, MigratedAccount> {
  const household = getUploadKeys()?.household;
  return new Map(
    Object.entries(read()).flatMap(([name, value]) => {
      const account = value as MigratedAccount;
      const isKnown = name.startsWith(PREFIX) && (!household || account.household === household);
      return isKnown ? [[name.slice(PREFIX.length), account] as const] : [];
    }),
  );
}

/** An account that is only copied in part goes on in the migration */
export const isFollowed = (monarchId: string): boolean => {
  const migrated = getMigrated().get(monarchId);
  return !migrated || migrated.finished !== undefined;
};

/** @param account - undefined forgets it */
export const storeMigrated = (monarchId: string, account: MigratedAccount | undefined): void =>
  write({ ...read(), [`${PREFIX}${monarchId}`]: account });

/**
 * How far back to read an account that Fistful does not have yet. What Monarch
 * has comes from there, and the month before is read as well, so that each
 * transaction from around that day finds its partner.
 */
export function getFirstMonth(monarchId: string | undefined): string {
  const finished = monarchId === undefined ? undefined : getMigrated().get(monarchId)?.finished;
  if (!finished) return read().since ?? getTodayLocal().slice(0, 7);
  const [year, month] = finished.split('-').map(Number);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
}

const isAmong = (households: string[], one: unknown): boolean => {
  const { household } = Object(one) as { household?: unknown };
  return typeof household !== 'string' || households.includes(household);
};

/** Whether this browser still knows a household that Fistful does not name. undefined when Fistful did not say. */
export const knowsDeletedHousehold = (households: string[] | undefined): households is string[] =>
  households !== undefined && Object.values(read()).some((one) => !isAmong(households, one));

/**
 * The user deleted their transactions on fistful.app. Sending them is off until
 * they turn it on again, and the migration is offered as if it had never been.
 * @param households - Those that Fistful still has. undefined when it did not say.
 */
export function forgetDeletedHousehold(households: string[] | undefined): void {
  if (!knowsDeletedHousehold(households)) return;
  const { uploads, since, isMigrationAnswered: isAnswered, ...migrated } = read();
  const left = Object.fromEntries(Object.entries(migrated).filter(([, account]) => isAmong(households, account)));
  // Sending may have been turned off before that, and then only the accounts tell
  const isStartingOver = uploads ? !isAmong(households, uploads) : Object.keys(left).length === 0;
  write(isStartingOver ? left : { ...left, uploads, since, isMigrationAnswered: isAnswered });
}

/** Leave nothing in this browser, and the other browsers as they are */
export function forgetUploadKeys(): void {
  setupStorage.delete(STORAGE.FISTFUL_UPLOADS);
}
