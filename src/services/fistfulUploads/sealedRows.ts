/**
 * Sealed Rows
 *
 * Locks what goes to Fistful in this browser, so that only the user's own
 * devices can open it. This script has the half of the key that locks, and
 * can't open anything it has sent.
 *
 * ML-KEM-768 with X25519 (X-Wing) hands over a fresh key for each sync, and
 * AES-256-GCM locks the contents with it.
 */

import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import {
  createTagger,
  deriveKey,
  encodeText,
  fromHex,
  joinBytes,
  lockBytes,
  toHex,
  type Bytes,
} from '../../core/locking';
import type { Balances, BankAccount, BankTransaction, Holdings, SkippedRow } from '../../integrations/accountFacts';

/** The shape of what is inside a lock */
const FORMAT = 1;
/** Of the sealed key */
const KEY_FORMAT = 1;

/** What this browser locks with. It opens nothing. */
export interface UploadKeys {
  household: string;
  /** Goes up when the household gets a new key */
  generation: number;
  publicKey: string;
  /** Makes the codes by which Fistful sees that two rows are the same, and nothing else about them */
  tagSecret: string;
}

/** One for each sync. Its key is only in memory, and gone with the page. */
export interface Envelope {
  id: string;
  generation: number;
  sealedKey: string;
}

interface Lock {
  /** The same contents always get the same one */
  contentTag: string;
  format: number;
  data: string;
}

export interface SealedTransaction {
  tag: string;
  matchTags: string[];
  month: string;
  status: string;
  lock: Lock;
  raw?: Lock;
}

/** Balances or holdings */
export interface SealedSnapshot {
  tag: string;
  lock: Lock;
}

/** The same contents always give the same text, whatever order their fields were set in */
function toStableText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(toStableText).join(',')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value ?? null);
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${toStableText(record[key])}`)
    .join(',')}}`;
}

async function gzip(contents: Bytes): Promise<Bytes> {
  const { readable, writable } = new CompressionStream('gzip');
  const writer = writable.getWriter();
  const written = writer.write(contents).then(() => writer.close());
  const zipped = await new Response(readable).arrayBuffer();
  await written;
  return new Uint8Array(zipped);
}

export interface Sealer {
  envelope: Envelope;
  sealAccount(account: BankAccount): Promise<{ tag: string; lock: Lock }>;
  /** @param account - The tag that `sealAccount` gave */
  sealTransactions(account: string, rows: BankTransaction[]): Promise<SealedTransaction[]>;
  sealSnapshots(account: string, snapshots: Array<Balances | Holdings>): Promise<SealedSnapshot[]>;
  sealReport(account: string, sync: string, skipped: SkippedRow[]): Promise<Lock>;
}

export async function createSealer(keys: UploadKeys): Promise<Sealer> {
  const { cipherText, sharedSecret } = xwing.encapsulate(fromHex(keys.publicKey));
  const key = await deriveKey(sharedSecret as Bytes, 'upload');
  const tag = await createTagger(fromHex(keys.tagSecret));

  /** @param place - Where it belongs. Put anywhere else, it does not open. */
  async function seal(value: unknown, place: string, isZipped = false): Promise<Lock> {
    const text = toStableText(value);
    const contents = encodeText(text);
    return {
      contentTag: await tag(`content|${place}|${text}`),
      format: FORMAT,
      data: toHex(
        await lockBytes(key, isZipped ? await gzip(contents) : contents, `${keys.household}|f${FORMAT}|${place}`),
      ),
    };
  }

  return {
    envelope: {
      id: crypto.randomUUID(),
      generation: keys.generation,
      sealedKey: toHex(joinBytes(new Uint8Array([KEY_FORMAT]), cipherText)),
    },

    async sealAccount({ number, continues, ...shown }) {
      const account = await tag(`account|${shown.institution}|${number}`);
      const earlier = continues && (await tag(`account|${continues.institution}|${continues.number}`));
      return { tag: account, lock: await seal({ ...shown, continues: earlier }, `account|${account}`) };
    },

    sealTransactions: (account, rows) =>
      Promise.all(
        rows.map(async ({ raw, matchKeys = [], ...shown }) => {
          const row = await tag(`transaction|${account}|${shown.id}`);
          const matches = await Promise.all([...new Set(matchKeys)].map((match) => tag(`match|${account}|${match}`)));
          return {
            tag: row,
            matchTags: matches,
            month: shown.date.slice(0, 7),
            status: shown.status,
            lock: await seal(matches.length > 0 ? { ...shown, matches } : shown, `transaction|${account}|${row}`),
            ...(raw === undefined ? {} : { raw: await seal(raw, `raw|${account}|${row}`, true) }),
          };
        }),
      ),

    sealSnapshots: (account, snapshots) =>
      Promise.all(
        snapshots.map(async (one) => {
          // A sync replaces what an earlier one said about the same period
          const period = one.what === 'balances' ? one.period : one.date;
          const slot = await tag(`slot|${account}|${one.what}|${period}`);
          return { tag: slot, lock: await seal(one, `snapshot|${account}|${slot}`) };
        }),
      ),

    sealReport: (account, sync, skipped) => seal({ skipped }, `report|${account}|${sync}`),
  };
}
