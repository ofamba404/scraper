/**
 * Bounded concurrency pool and retry helper for network/file I/O.
 */

/**
 * Run an async worker over `items` with at most `concurrency` in-flight tasks.
 * Preserves input order in the returned array.
 *
 * @template T, R
 * @param {T[]} items
 * @param {number} concurrency
 * @param {(item: T, index: number) => Promise<R>} worker
 * @returns {Promise<R[]>}
 */
export async function runPool(items, concurrency, worker) {
  const list = Array.from(items);
  if (!list.length) return [];
  const limit = Math.max(1, Math.min(concurrency || 6, list.length));
  const results = new Array(list.length);
  let cursor = 0;

  async function next() {
    while (cursor < list.length) {
      const idx = cursor++;
      results[idx] = await worker(list[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => next()));
  return results;
}

/**
 * Retry a transient async operation with exponential backoff.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{ retries?: number, baseDelayMs?: number, shouldRetry?: (err: any) => boolean }} [opts]
 * @returns {Promise<T>}
 */
export async function withRetry(fn, {
  retries = 2,
  baseDelayMs = 350,
  shouldRetry = (err) => {
    const msg = String(err?.message || err || '');
    return /429|500|502|503|504|ECONNRESET|ETIMEDOUT|socket hang up|timeout/i.test(msg);
  },
} = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= retries || !shouldRetry(err)) throw err;
      const delay = baseDelayMs * (2 ** attempt) + Math.floor(Math.random() * 120);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}
