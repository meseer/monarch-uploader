/**
 * Read cache
 *
 * Some answers cover several accounts of one sync, such as the list of all of them.
 * What belongs to one account is held by the sync itself instead (ADR-021). While
 * `withReadCache` runs, `readOnce` asks for it once and shares the answer.
 * Everything is forgotten when the sync ends, and nothing is stored. Outside
 * `withReadCache`, `readOnce` always loads.
 *
 * @module core/readCache
 */

let entries: Map<string, Promise<unknown>> | null = null;

/** Share what `readOnce` loads until `work` is done. */
export async function withReadCache<T>(work: () => Promise<T>): Promise<T> {
  if (entries) return work();
  entries = new Map();
  try {
    return await work();
  } finally {
    entries = null;
  }
}

/**
 * The value loaded earlier under `key`, or a new one. A failed load is not
 * kept, so the next caller tries again.
 *
 * @param isUsable - Whether an earlier value will do; when not, it is replaced
 */
export async function readOnce<T>(
  key: string,
  load: () => Promise<T>,
  isUsable: (value: T) => boolean = () => true,
): Promise<T> {
  const cache = entries;
  if (!cache) return load();

  const earlier = cache.get(key) as Promise<T> | undefined;
  if (earlier !== undefined) {
    const value = await earlier;
    if (isUsable(value)) return value;
  }

  const loading = load();
  cache.set(key, loading);
  try {
    return await loading;
  } catch (error) {
    if (cache.get(key) === loading) cache.delete(key);
    throw error;
  }
}
