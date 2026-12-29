/**
 * Event blocked bootstrap. Matches in one event share teams and conditions, so resampling
 * matches independently understates the error.
 *
 * `statistic` decides which error you get. An acceptance rule on a difference between two
 * models must use the paired per match difference. A published interval around one model's
 * score must use its level. Using one for the other rejects real gains or overstates certainty.
 */

/** The least a unit needs to be blocked: its event. */
export interface EventBlockedUnit {
  readonly eventKey: string;
}

/** A resampled interval, reported with enough context that a reader can tell what was actually resampled. */
export interface EventBootstrapResult {
  /** `statistic` on the full, unresampled units. */
  readonly pointEstimate: number;
  /** Sample standard deviation of the resampled statistics. */
  readonly standardError: number;
  readonly resamples: number;
  /** Number of event blocks, the effective sample size. */
  readonly eventCount: number;
  readonly matchCount: number;
  readonly seed: number;
  /** The 2.5 and 97.5 percentiles of the resampled statistics. */
  readonly percentile: { readonly lower: number; readonly upper: number };
}

export const DEFAULT_EVENT_BOOTSTRAP_RESAMPLES = 2000;

export const DEFAULT_EVENT_BOOTSTRAP_SEED = 42;

export interface EventBootstrapOptions {
  readonly resamples?: number;
  readonly seed?: number;
}

/** Mulberry32, copied to avoid importing a browser client module. */
function mulberry32(seed: number): () => number {
  let t = seed;
  return () => {
    t += 0x6d2b79f5;
    let t2 = Math.imul(t ^ (t >>> 15), t | 1);
    t2 ^= t2 + Math.imul(t2 ^ (t2 >>> 7), t2 | 61);
    return ((t2 ^ (t2 >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleStandardDeviation(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const sumSquares = values.reduce((sum, v) => sum + (v - mean) * (v - mean), 0);
  return Math.sqrt(sumSquares / (values.length - 1));
}

/** Linearly interpolated percentile of an ascending array. */
function percentileOfSorted(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return Number.NaN;
  if (sorted.length === 1) return sorted[0]!;
  const position = fraction * (sorted.length - 1);
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  if (lowerIndex === upperIndex) return sorted[lowerIndex]!;
  const weight = position - lowerIndex;
  return sorted[lowerIndex]! * (1 - weight) + sorted[upperIndex]! * weight;
}

/**
 * Resamples event blocks with replacement and applies `statistic` to each pool. Blocks are in
 * first appearance order, so a seed gives the same result on the same stream.
 *
 * Throws below 2 blocks: one block would report a standard error of 0, a false certainty.
 */
export function eventBlockedBootstrap<T extends EventBlockedUnit>(
  units: readonly T[],
  statistic: (sample: readonly T[]) => number,
  options: EventBootstrapOptions = {}
): EventBootstrapResult {
  const resamples = options.resamples ?? DEFAULT_EVENT_BOOTSTRAP_RESAMPLES;
  const seed = options.seed ?? DEFAULT_EVENT_BOOTSTRAP_SEED;
  if (!Number.isInteger(resamples) || resamples < 2) {
    throw new Error(`eventBlockedBootstrap: resamples must be an integer >= 2, got ${resamples}`);
  }

  const blocksByEvent = new Map<string, T[]>();
  for (const unit of units) {
    const existing = blocksByEvent.get(unit.eventKey);
    if (existing) existing.push(unit);
    else blocksByEvent.set(unit.eventKey, [unit]);
  }

  const blocks = [...blocksByEvent.values()];
  const eventCount = blocks.length;
  if (eventCount < 2) {
    throw new Error(
      `eventBlockedBootstrap: needs at least 2 distinct event blocks to report a standard error, got ${eventCount} — ` +
        `a bootstrap over a single block reports an SE of exactly 0, which is a false claim of certainty rather than a measurement`
    );
  }

  const pointEstimate = statistic(units);

  const rng = mulberry32(seed);
  const resampled: number[] = [];
  for (let r = 0; r < resamples; r++) {
    const pool: T[] = [];
    for (let b = 0; b < eventCount; b++) {
      const index = Math.floor(rng() * eventCount);
      // Guards against a future PRNG returning exactly 1.
      const block = blocks[index < eventCount ? index : eventCount - 1]!;
      for (const unit of block) pool.push(unit);
    }
    resampled.push(statistic(pool));
  }

  const sorted = [...resampled].sort((a, b) => a - b);

  return {
    pointEstimate,
    standardError: sampleStandardDeviation(resampled),
    resamples,
    eventCount,
    matchCount: units.length,
    seed,
    percentile: { lower: percentileOfSorted(sorted, 0.025), upper: percentileOfSorted(sorted, 0.975) },
  };
}
