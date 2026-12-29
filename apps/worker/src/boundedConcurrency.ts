/**
 * Concurrency helpers for the tick's per event passes. `mapWithConcurrency` starts items in input
 * order, keeps at most `limit` in flight, and returns `Promise.allSettled` shaped results.
 */
/**
 * Events in flight per pass. Workers allow six open outbound connections per invocation. Defined
 * here so `liveEventPass.ts` need not import `scheduled.ts`.
 */
export const EVENT_CONCURRENCY = 6;

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  if (!Number.isFinite(limit) || limit < 1) {
    throw new Error(`mapWithConcurrency: limit must be at least 1, got ${limit}`);
  }
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;

  // Each lane takes an index synchronously, so no two claim the same item.
  async function lane(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = { status: "fulfilled", value: await fn(items[index] as T, index) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  }

  const lanes: Promise<void>[] = [];
  for (let i = 0; i < Math.min(limit, items.length); i++) lanes.push(lane());
  await Promise.all(lanes);
  return results;
}

/** Runs the sections handed to it one at a time, in the order they were handed over. */
export interface SerialLock {
  run<T>(section: () => Promise<T>): Promise<T>;
}

/**
 * A lock for the part of a tick that must stay sequential: the fold, which rewrites each
 * algorithm's shared league row. A rejection does not block the next section.
 */
export function createSerialLock(): SerialLock {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(section: () => Promise<T>): Promise<T> {
      const result = tail.then(section);
      tail = result.catch(() => undefined);
      return result;
    },
  };
}

/** Runs the sections handed to it one at a time PER KEY, in arrival order; sections on different keys overlap. */
export interface KeyedLock {
  run<T>(key: string, section: () => Promise<T>): Promise<T>;
  /** Keys with work queued or running. For tests. */
  readonly size: number;
}

/**
 * A lock per key, the artifact's R2 key. Two events folding at once must not merge one team's page
 * over the same stale read, or the later write drops the earlier matches.
 */
export function createKeyedLock(): KeyedLock {
  const tails = new Map<string, Promise<unknown>>();
  return {
    run<T>(key: string, section: () => Promise<T>): Promise<T> {
      const result = (tails.get(key) ?? Promise.resolve()).then(section);
      const tail = result.catch(() => undefined);
      tails.set(key, tail);
      void tail.then(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
      return result;
    },
    get size(): number {
      return tails.size;
    },
  };
}
