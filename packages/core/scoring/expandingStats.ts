/**
 * Expanding window (Welford) mean and variance. Walk forward safe: later
 * observations can never change an earlier result. Updates never mutate.
 */

export interface ExpandingStats {
  readonly count: number;
  readonly mean: number;
  /** Sum of squared deviations from the running mean. */
  readonly m2: number;
}

const EMPTY_STATS: ExpandingStats = { count: 0, mean: 0, m2: 0 };

export function emptyExpandingStats(): ExpandingStats {
  return EMPTY_STATS;
}

/** Returns a new `ExpandingStats` with `x` folded in. */
export function foldObservation(stats: ExpandingStats, x: number): ExpandingStats {
  const count = stats.count + 1;
  const delta = x - stats.mean;
  const mean = stats.mean + delta / count;
  const delta2 = x - mean;
  const m2 = stats.m2 + delta * delta2;
  return { count, mean, m2 };
}

/** Population SD. Returns `fallback` when `count < 2`, never 0 or `NaN`. */
export function standardDeviation(stats: ExpandingStats, fallback: number): number {
  if (stats.count < 2) return fallback;
  return Math.sqrt(stats.m2 / stats.count);
}

/**
 * Keeps the old mean and SD as a prior worth `pseudoCount` observations. Use at
 * a regime boundary (a new season): carrying the real count forward means new
 * data can never outvote the old, which flattens EPA's win probabilities.
 * Returns the input untouched below 2.
 */
export function reseedFromPrior(stats: ExpandingStats, pseudoCount: number): ExpandingStats {
  if (stats.count < 2 || pseudoCount < 2) return stats;
  const variance = stats.m2 / stats.count;
  return { count: pseudoCount, mean: stats.mean, m2: variance * pseudoCount };
}
