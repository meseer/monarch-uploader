/**
 * Setup Lock
 *
 * Locks the part of the user's setup that is about their accounts, so that
 * Fistful keeps it without being able to read it. The key comes from a window
 * of fistful.app, locked with a code that only this page and that window know.
 * It opens the setup only, and only for whoever is signed in to Fistful (ADR-014).
 */

import {
  createTagger,
  decodeText,
  deriveBytes,
  deriveKey,
  encodeText,
  fromHex,
  lockBytes,
  openBytes,
  randomBytes,
  toHex,
} from '../../core/locking';

/** Where a part of the setup belongs. With its kind and format, so that nobody can pass one value off as another. */
export const partPlace = (id: string, format: number): string => `part ${id} ${format}`;

/** Where a batch in the record of uploads belongs */
export const batchPlace = (account: string, batch: string): string => `batch ${account} ${batch}`;

/** @param place - Where the value belongs, from `partPlace` or `batchPlace`. Put anywhere else, it does not open. */
const lock = async (key: CryptoKey, contents: unknown, place: string): Promise<string> =>
  toHex(await lockBytes(key, encodeText(JSON.stringify(contents)), place));

const open = async (key: CryptoKey, locked: string, place: string): Promise<unknown> =>
  JSON.parse(decodeText(await openBytes(key, fromHex(locked), place)));

/** What locks and opens the user's setup */
export interface SetupLock {
  /** What it was created with, so that the next page needs no window */
  key: string;
  /** Which of the user's keys it is, once Fistful has said so. It goes up with a new one. */
  generation?: number;
  /** The name Fistful sees for something it must not know. The same thing gets the same one in every browser. */
  nameFor(what: string): Promise<string>;
  lock(place: string, contents: unknown): Promise<string>;
  open(place: string, locked: string): Promise<unknown>;
}

export async function createSetupLock(setupKey: string): Promise<SetupLock> {
  const secret = fromHex(setupKey);
  if (secret.length !== 32) throw new Error('Not a setup key');
  const key = await deriveKey(secret, 'setup contents');
  return {
    key: setupKey,
    nameFor: await createTagger(await deriveBytes(secret, 'setup names')),
    lock: (place, contents) => lock(key, contents, `setup ${place}`),
    open: (place, locked) => open(key, locked, `setup ${place}`),
  };
}

/** The answer that fistful.app's window leaves. The code goes after the # of its address, which no browser sends to a server. */
export interface Handover {
  /** Where the answer will be. It does not give the code away. */
  id: string;
  open(locked: string): Promise<HandedOver>;
}

export interface HandedOver {
  lock: SetupLock;
  /** What transactions are locked with, if the window was opened for that */
  uploads?: unknown;
}

export const newHandoverCode = (): string => toHex(randomBytes(32));

export async function createHandover(code: string): Promise<Handover> {
  const secret = fromHex(code);
  const id = toHex((await deriveBytes(secret, 'handover id')).slice(0, 16));
  const key = await deriveKey(secret, 'handover');
  return {
    id,
    async open(locked) {
      const { setupKey, uploads } = (await open(key, locked, `handover|${id}`)) as {
        setupKey: string;
        uploads?: unknown;
      };
      return { lock: await createSetupLock(setupKey), uploads };
    },
  };
}
