/**
 * Mid-rank percentiles, `(below + 0.5 * equal) / n * 100`, over the whole season
 * pool, never a visible subset. A team with no value gets no percentile, not 0.
 *
 * A tier is a function of (value, pool) on every surface: `publish.ts` builds
 * one pool per (algorithm, season) from each team's last official match, and
 * every published percentile goes through `goodnessPercentileAgainstPools`, as
 * does the live Worker's Teams row re-derivation.
 */
import { COMPONENT_GROUP_METRIC_KEYS } from "../core/algorithms/breakdown/index.js";
import { TOTAL_METRIC_KEY, type TeamMetric, type TeamMetrics } from "../core/algorithms/types.js";
import { goodnessPercentile, metricDirectionOrDefault } from "./metricDirection.js";
import { publishedTierForPercentile, type SeasonTierCutEntry, type SeasonTierCuts } from "../wire/pageArtifacts.js";
import { roundMetric, roundTo, ROUNDING_RULE } from "../wire/rounding.js";

/**
 * `TeamMetric` plus publish time rank fields. `percentile` is a goodness rank
 * (inverted for lower-is-better metrics), so tier code needs no direction.
 * `tier` is the teams row's compact form; no record carries both.
 */
export type TeamMetricWithPercentile = TeamMetric & { percentile?: number; tier?: "rare" | "epic" | "legendary" };

/** Team key to its metrics, each optionally with `percentile`. */
export type TeamMetricsWithPercentile = Record<string, Record<string, TeamMetricWithPercentile>>;

/**
 * Percentiles in the same order as `values`; ties share one. O(n log n),
 * since a season pool is about 3,700 teams.
 */
export function percentileRanks(values: readonly number[]): number[] {
  const n = values.length;
  if (n === 0) return [];

  const indexed = values.map((value, index) => ({ value, index }));
  indexed.sort((a, b) => a.value - b.value);

  const result = new Array<number>(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && indexed[j + 1]!.value === indexed[i]!.value) j++;
    // Sorted positions i..j are tied.
    const countStrictlyBelow = i;
    const countEqual = j - i + 1;
    const pct = roundTo(((countStrictlyBelow + 0.5 * countEqual) / n) * 100, ROUNDING_RULE.percentile);
    for (let k = i; k <= j; k++) {
      result[indexed[k]!.index] = pct;
    }
    i = j + 1;
  }
  return result;
}

/**
 * A new record with goodness `percentile` on each metric; the input is shared,
 * so it is never mutated. Pool membership comes from `teamKeys` alone, not from
 * the keys of `metricsByTeam`. Uses the lenient direction lookup so an unknown
 * name cannot crash a multi hour publish.
 */
export function withPercentiles(
  metricsByTeam: TeamMetrics,
  teamKeys: readonly string[],
  sortedPools: ReadonlyMap<string, readonly number[]> = sortedPoolsByMetric(metricsByTeam, teamKeys)
): TeamMetricsWithPercentile {
  const inPool = new Set(teamKeys);
  const result: TeamMetricsWithPercentile = {};
  for (const [teamKey, metrics] of Object.entries(metricsByTeam)) {
    const newMetrics: Record<string, TeamMetricWithPercentile> = {};
    const ranked = inPool.has(teamKey);
    for (const [name, metric] of Object.entries(metrics)) {
      const pct = ranked && metric.value !== undefined ? goodnessPercentileAgainstPools(sortedPools, name, metric.value) : undefined;
      newMetrics[name] = pct !== undefined ? { ...metric, percentile: pct } : { ...metric };
    }
    result[teamKey] = newMetrics;
  }
  return result;
}

/**
 * The one function every published percentile goes through. Rounds the value to
 * display precision, as the pool is, then applies the metric's direction.
 * `undefined` when the metric has no pool, never 0.
 */
export function goodnessPercentileAgainstPools(
  sortedPools: ReadonlyMap<string, readonly number[]>,
  metricName: string,
  value: number
): number | undefined {
  const pool = sortedPools.get(metricName);
  if (pool === undefined) return undefined;
  return goodnessPercentile(percentileAgainstSortedPool(pool, roundMetric(value)), metricDirectionOrDefault(metricName));
}

/**
 * One team's metrics with percentiles, limited to `allowlist` when given.
 * Returns new objects, since callers reuse history rows.
 */
export function withPoolPercentiles(
  metrics: Readonly<Record<string, TeamMetric>>,
  sortedPools: ReadonlyMap<string, readonly number[]>,
  allowlist?: readonly string[]
): Record<string, TeamMetricWithPercentile> {
  const result: Record<string, TeamMetricWithPercentile> = {};
  for (const [name, metric] of Object.entries(metrics)) {
    const pct = allowlist === undefined || allowlist.includes(name) ? goodnessPercentileAgainstPools(sortedPools, name, metric.value) : undefined;
    result[name] = pct !== undefined ? { ...metric, percentile: pct } : { ...metric };
  }
  return result;
}

/** A zero for an empty pool would claim bottom of field. `sortedPoolsByMetric` omits empty pools, so this firing is a defect. */
export class EmptyPoolError extends Error {
  constructor() {
    super("percentileAgainstSortedPool: an empty pool has no defensible percentile");
    this.name = "EmptyPoolError";
  }
}

/**
 * Percentile of any value, often an earlier one, against the season's last
 * official match field (not the field as of that match). Unrounded input and no
 * direction: publish through `goodnessPercentileAgainstPools`. Same formula as
 * `percentileRanks`, so a value equal to a pool member agrees exactly.
 */
export function percentileAgainstSortedPool(sortedValues: readonly number[], value: number): number {
  const n = sortedValues.length;
  if (n === 0) {
    throw new EmptyPoolError();
  }

  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedValues[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  const countStrictlyBelow = lo;

  let equalEnd = countStrictlyBelow;
  while (equalEnd < n && sortedValues[equalEnd] === value) equalEnd++;
  const countEqual = equalEnd - countStrictlyBelow;

  return roundTo(((countStrictlyBelow + 0.5 * countEqual) / n) * 100, ROUNDING_RULE.percentile);
}

/**
 * The season ranking pool: ascending values per metric, over `teamKeys` only. A
 * metric nobody has is omitted, not mapped to an empty array.
 *
 * Pooled at display precision (`roundMetric`): teams that print the same number
 * must share a percentile, and the live Worker only sees rounded values, so it
 * can only reproduce the offline tiers if this pool is rounded too.
 */
export function sortedPoolsByMetric(metricsByTeam: TeamMetrics, teamKeys: readonly string[]): Map<string, number[]> {
  const valuesByMetric = new Map<string, number[]>();
  for (const teamKey of teamKeys) {
    const metrics = metricsByTeam[teamKey];
    if (!metrics) continue;
    for (const [name, metric] of Object.entries(metrics)) {
      if (metric.value === undefined) continue;
      const value = roundMetric(metric.value);
      const values = valuesByMetric.get(name);
      if (values) values.push(value);
      else valuesByMetric.set(name, [value]);
    }
  }
  for (const values of valuesByMetric.values()) values.sort((a, b) => a - b);
  return valuesByMetric;
}

/** A non-empty pool always reaches every band, so this is a defect signal. */
export class TierCutUnreachableError extends Error {
  constructor(metricName: string, tier: "rare" | "epic" | "legendary") {
    super(`buildTierCutsFromPools: metric "${metricName}" never reaches tier "${tier}" against its own pool — a non-empty pool should always reach every band`);
    this.name = "TierCutUnreachableError";
  }
}

/** Common (`undefined`) ranks lowest. */
const PUBLISHED_TIER_RANK: Record<"rare" | "epic" | "legendary", number> = { rare: 1, epic: 2, legendary: 3 };

function tierAtLeast(tier: "rare" | "epic" | "legendary" | undefined, target: "rare" | "epic" | "legendary"): boolean {
  if (tier === undefined) return false;
  return PUBLISHED_TIER_RANK[tier] >= PUBLISHED_TIER_RANK[target];
}

/**
 * The three tier cuts per metric that `tierFromCuts` (`tierCuts.ts`) evaluates,
 * so the pool itself need not ship.
 *
 * Why three numbers suffice: a tier is a monotone step function of the rounded
 * value (percentile is non-decreasing, direction is identity or `100 - p`, and
 * the tier cuts are non-decreasing), with at most three steps.
 *
 * Why the candidates find them: the percentile is constant between consecutive
 * pool values, so the tier can only change at a pool value or one grid step
 * past it. Trying every pool value and one step either side covers that, and
 * the steps beyond both ends make every band reachable.
 *
 * Use `roundMetric(v ± 0.01)`, never the bare sum: float addition can leave the
 * grid and misclassify a value on the boundary.
 *
 * Keys match `sortedPools` exactly, so `sigma` is absent because the pool lacks
 * it.
 */
export function buildTierCutsFromPools(sortedPools: ReadonlyMap<string, readonly number[]>): SeasonTierCuts {
  const result: Record<string, SeasonTierCutEntry> = {};
  for (const [metricName, pool] of sortedPools) {
    if (pool.length === 0) continue; // Never true for sortedPoolsByMetric's own output; defensive only.
    const direction = metricDirectionOrDefault(metricName);
    const lower = direction === "lower-is-better";

    const distinct = Array.from(new Set(pool)).sort((a, b) => a - b);
    const candidateSet = new Set<number>();
    for (const v of distinct) {
      candidateSet.add(v);
      candidateSet.add(roundMetric(v - 0.01));
      candidateSet.add(roundMetric(v + 0.01));
    }
    candidateSet.add(roundMetric(distinct[0]! - 0.01));
    candidateSet.add(roundMetric(distinct[distinct.length - 1]! + 0.01));
    const ascending = Array.from(candidateSet).sort((a, b) => a - b);

    const tierAtCandidate = (candidate: number) =>
      publishedTierForPercentile(goodnessPercentile(percentileAgainstSortedPool(pool, roundMetric(candidate)), direction));

    // Higher is better: the smallest candidate reaching the band. Lower is
    // better: the largest, so scan from the top.
    const cutFor = (target: "rare" | "epic" | "legendary"): number => {
      const ordered = lower ? [...ascending].reverse() : ascending;
      for (const candidate of ordered) {
        if (tierAtLeast(tierAtCandidate(candidate), target)) return candidate;
      }
      throw new TierCutUnreachableError(metricName, target);
    };

    result[metricName] = {
      cuts: [cutFor("rare"), cutFor("epic"), cutFor("legendary")],
      ...(lower ? { lower: true as const } : {}),
    };
  }
  return result;
}

/**
 * The metrics that get a percentile on history rows. Only these, for size: a
 * team season artifact has hundreds of rows with over a dozen metrics each.
 */
export const HISTORY_PERCENTILE_METRIC_KEYS: readonly string[] = [...Object.values(COMPONENT_GROUP_METRIC_KEYS), TOTAL_METRIC_KEY];

