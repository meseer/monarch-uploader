/**
 * Read cache
 *
 * Several steps and accounts of one sync need the same data. While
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

/**
 * A paginated value built up across calls during one sync, such as a
 * newest-first transaction list. Later calls that need older items continue
 * from the page where the earlier call stopped instead of starting over.
 *
 * Calls for the same key are serialized so concurrent readers never fetch the
 * same page twice. If a page fails, pages already fetched stay kept and the
 * next call resumes from the failed page.
 */
export async function extendReadCache<S>(
  key: string,
  create: () => S,
  extend: (state: S) => Promise<void>,
): Promise<S> {
  const slot = await readOnce(key, async () => ({ state: create(), pending: Promise.resolve() }));
  const run = slot.pending.catch(() => undefined).then(() => extend(slot.state));
  slot.pending = run;
  await run;
  return slot.state;
}
