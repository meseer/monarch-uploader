/**
 * Locking
 *
 * The one way this script locks something so that only whoever has the key can
 * open it: AES-256-GCM, with a key made by HKDF. Every locked value starts with
 * a format number and is bound to the place it belongs.
 */

/** Every locked value starts with it, so the method can change later without guessing */
const FORMAT = 1;
const IV_BYTES = 12;
const LENGTH_BYTES = 4;

export type Bytes = Uint8Array<ArrayBuffer>;

export const encodeText = (text: string): Bytes => new TextEncoder().encode(text) as Bytes;
export const decodeText = (bytes: Bytes): string => new TextDecoder().decode(bytes);
export const randomBytes = (length: number): Bytes => crypto.getRandomValues(new Uint8Array(length));

export function joinBytes(...parts: Uint8Array[]): Bytes {
  const joined = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  parts.forEach((part) => {
    joined.set(part, at);
    at += part.length;
  });
  return joined;
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function fromHex(text: string): Bytes {
  if (text.length % 2 !== 0 || !/^[0-9a-f]*$/.test(text)) throw new Error('Not a locked value');
  return Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}

export async function deriveBytes(secret: Bytes, purpose: string): Promise<Bytes> {
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new Uint8Array(32),
        info: encodeText(`v${FORMAT} ${purpose}`),
      },
      base,
      256,
    ),
  );
}

export async function deriveKey(secret: Bytes, purpose: string): Promise<CryptoKey> {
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

/** @param place - Where the value belongs. Put anywhere else, it does not open. */
export async function lockBytes(key: CryptoKey, contents: Bytes, place: string): Promise<Bytes> {
  const iv = randomBytes(IV_BYTES);
  const body = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encodeText(place) },
    key,
    pad(contents),
  );
  return joinBytes(new Uint8Array([FORMAT]), iv, new Uint8Array(body));
}

export async function openBytes(key: CryptoKey, locked: Bytes, place: string): Promise<Bytes> {
  if (locked[0] !== FORMAT) throw new Error('Locked in a way that this version does not know');
  const iv = locked.slice(1, 1 + IV_BYTES);
  const body = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: encodeText(place) },
    key,
    locked.slice(1 + IV_BYTES),
  );
  return unpad(new Uint8Array(body));
}

/** A keyed hash, shortened to 16 bytes: the same thing always gets the same one, and nobody else can make it */
export async function createTagger(secret: Bytes): Promise<(what: string) => Promise<string>> {
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return async (what) => toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encodeText(what))).slice(0, 16));
}
