/**
 * Upload Keys
 *
 * What this browser locks transactions with before they go to Fistful. Kept as
 * a locked part of the setup, so the user's other browsers get it with the rest.
 * It opens nothing.
 */

import { STORAGE } from '../../core/config';
import { setupStorage } from '../../core/storageAdapter';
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

/** null while sending transactions is off */
export function getUploadKeys(): UploadKeys | null {
  try {
    const stored = JSON.parse((setupStorage.get(STORAGE.FISTFUL_UPLOADS, null) as string | null) ?? 'null') as {
      uploads?: unknown;
    } | null;
    return isUploadKeys(stored?.uploads) ? stored.uploads : null;
  } catch {
    return null;
  }
}

/** @param uploads - null turns it off, in the user's other browsers as well */
export function storeUploadKeys(uploads: UploadKeys | null): void {
  setupStorage.set(STORAGE.FISTFUL_UPLOADS, JSON.stringify(uploads ? { uploads } : {}));
}

/** Leave nothing in this browser, and the other browsers as they are */
export function forgetUploadKeys(): void {
  setupStorage.delete(STORAGE.FISTFUL_UPLOADS);
}
