import { createDecipheriv, hkdfSync } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';

const HEX = 'hex';
const pair = xwing.keygen(new Uint8Array(32).fill(7));

/** What a browser gets to lock transactions with */
export const UPLOAD_KEYS = {
  household: 'house',
  generation: 1,
  publicKey: Buffer.from(pair.publicKey).toString(HEX),
  tagSecret: '22'.repeat(32),
};

/** Opens what was sent, as only the user's own devices can */
export function openSent({ sealedKey }, { data, format }, place, isZipped = false) {
  const secret = xwing.decapsulate(Uint8Array.from(Buffer.from(sealedKey, HEX).subarray(1)), pair.secretKey);
  const key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(32), 'v1 upload', 32));
  const locked = Buffer.from(data, HEX);
  const decipher = createDecipheriv('aes-256-gcm', key, locked.subarray(1, 13))
    .setAAD(Buffer.from(`${UPLOAD_KEYS.household}|f${format}|${place}`))
    .setAuthTag(locked.subarray(-16));
  const padded = Buffer.concat([decipher.update(locked.subarray(13, -16)), decipher.final()]);
  const contents = padded.subarray(4, 4 + padded.readUInt32BE());
  return JSON.parse((isZipped ? gunzipSync(contents) : contents).toString());
}
