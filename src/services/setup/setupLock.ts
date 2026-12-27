/**
 * Setup Lock
 *
 * Locks the part of the user's setup that is about their accounts, so that
 * Fistful keeps it without being able to read it. The key comes from a window
 * of fistful.app, locked with a code that only this page and that window know.
 * It opens the setup only, and only for whoever is signed in to Fistful (ADR-014).
 */

/** Every locked value starts with it, so the method can change later without guessing */
const FORMAT = 1;
const IV_BYTES = 12;
const LENGTH_BYTES = 4;

type Bytes = Uint8Array<ArrayBuffer>;

const encode = (text: string): Bytes => new TextEncoder().encode(text) as Bytes;
const decode = (bytes: Bytes): string => new TextDecoder().decode(bytes);
const random = (length: number): Bytes => crypto.getRandomValues(new Uint8Array(length));

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function fromHex(text: string): Bytes {
  if (text.length % 2 !== 0 || !/^[0-9a-f]*$/.test(text)) throw new Error('Not a locked value');
  return Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}

async function deriveBytes(secret: Bytes, purpose: string): Promise<Bytes> {
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new Uint8Array(32),
        info: encode(`v${FORMAT} ${purpose}`),
      },
      base,
      256,
    ),
  );
}

async function deriveKey(secret: Bytes, purpose: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', await deriveBytes(secret, purpose), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Lengths are rounded up, so a long name cannot be told from a short one */
function pad(contents: Bytes): Bytes {
  const needed = contents.length + LENGTH_BYTES;
  const step = needed <= 4096 ? 64 : 1024;
  const padded = new Uint8Array(Math.ceil(needed / step) * step);
  new DataView(padded.buffer).setUint32(0, contents.length);
  padded.set(contents, LENGTH_BYTES);
  return padded;
}

function unpad(padded: Bytes): Bytes {
  return padded.slice(LENGTH_BYTES, LENGTH_BYTES + new DataView(padded.buffer).getUint32(0));
}

/** Where a part of the setup belongs. With its kind and format, so that nobody can pass one value off as another. */
export const partPlace = (id: string, format: number): string => `part ${id} ${format}`;

/** Where a batch in the record of uploads belongs */
export const batchPlace = (account: string, batch: string): string => `batch ${account} ${batch}`;

/** @param place - Where the value belongs, from `partPlace` or `batchPlace`. Put anywhere else, it does not open. */
async function lock(key: CryptoKey, contents: unknown, place: string): Promise<string> {
  const iv = random(IV_BYTES);
  const body = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encode(place) },
    key,
    pad(encode(JSON.stringify(contents))),
  );
  return toHex(new Uint8Array([FORMAT, ...iv, ...new Uint8Array(body)]));
}

async function open(key: CryptoKey, locked: string, place: string): Promise<unknown> {
  const bytes = fromHex(locked);
  if (bytes[0] !== FORMAT) throw new Error('Locked in a way that this version does not know');
  const iv = bytes.slice(1, 1 + IV_BYTES);
  const body = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: encode(place) },
    key,
    bytes.slice(1 + IV_BYTES),
  );
  return JSON.parse(decode(unpad(new Uint8Array(body))));
}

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
  const names = await crypto.subtle.importKey(
    'raw',
    await deriveBytes(secret, 'setup names'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return {
    key: setupKey,
    nameFor: async (what) => toHex(new Uint8Array(await crypto.subtle.sign('HMAC', names, encode(what))).slice(0, 16)),
    lock: (place, contents) => lock(key, contents, `setup ${place}`),
    open: (place, locked) => open(key, locked, `setup ${place}`),
  };
}

/** The answer that fistful.app's window leaves. The code goes after the # of its address, which no browser sends to a server. */
export interface Handover {
  /** Where the answer will be. It does not give the code away. */
  id: string;
  open(locked: string): Promise<SetupLock>;
}

export const newHandoverCode = (): string => toHex(random(32));

export async function createHandover(code: string): Promise<Handover> {
  const secret = fromHex(code);
  const id = toHex((await deriveBytes(secret, 'handover id')).slice(0, 16));
  const key = await deriveKey(secret, 'handover');
  return {
    id,
    open: async (locked) =>
      createSetupLock(((await open(key, locked, `handover|${id}`)) as { setupKey: string }).setupKey),
  };
}
