/**
 * Map `fn` over `items` with at most `limit` calls in flight at once, preserving
 * input order in the result. `limit` is clamped to a whole number of at least 1
 * (a non-finite or `< 1` value becomes 1), so a limit of 1 runs strictly
 * sequentially and a bad cap never silently drops the batch. `fn` receives each
 * item and its original index.
 *
 * There is no built-in error handling: if any `fn` call rejects, the returned
 * promise rejects. Callers that must not abort the batch (e.g. the loop, where
 * each item already resolves to a result object) should make `fn` never throw.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const cap = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 1;
  const results = new Array<R>(items.length);
  let next = 0;

  async function worker(): Promise<void> {
    // `next++` is atomic in single-threaded JS, so each index is taken once.
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T, index);
    }
  }

  const workerCount = Math.min(cap, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
