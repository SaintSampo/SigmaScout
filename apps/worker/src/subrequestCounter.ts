/** A count of subrequests spent, for the tick log. It never refuses. */
export class SubrequestCounter {
  #used = 0;

  get used(): number {
    return this.#used;
  }

  spend(n = 1): void {
    this.#used += n;
  }
}

/**
 * Rotates `items` to start at `offset`. The offset advances each tick so a tick
 * that stops early never starves the tail of the list.
 */
export function rotate<T>(items: readonly T[], offset: number): T[] {
  const n = items.length;
  if (n === 0) return [];
  const start = ((offset % n) + n) % n; // defensive against a negative offset
  return [...items.slice(start), ...items.slice(0, start)];
}

/** A fixed order for `rotate`, so `offset` means the same thing across ticks. */
export function sortEventKeys(eventKeys: readonly string[]): string[] {
  return [...eventKeys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
