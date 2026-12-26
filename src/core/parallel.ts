/**
 * Parallel work with a limit
 *
 * For a list of requests that do not depend on each other. The limit keeps a
 * long list from hitting an institution with everything at once.
 *
 * @module core/parallel
 */

/** Checked on live institutions, which answer this many at once without errors */
const DEFAULT_LIMIT = 4;

/**
 * Run `work` for every item, at most `limit` at a time.
 *
 * The first error stops new items from starting and is thrown.
 *
 * @param work - Gets the item and its index; items start in order
 * @returns Results in the order of the items
 */
export async function mapInParallel<T, R>(
  items: readonly T[],
  work: (item: T, index: number) => Promise<R>,
  limit = DEFAULT_LIMIT,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;

  const runNext = async (): Promise<void> => {
    while (next < items.length && !failed) {
      const index = next;
      next += 1;
      try {
        results[index] = await work(items[index], index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runNext));
  return results;
}
