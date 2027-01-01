/** Declares whether higher or lower is better for each published metric name. */
import {
  BREAKDOWN_REGISTERED_SEASONS,
  componentMapForSeason,
  COMPONENT_GROUP_METRIC_KEYS,
} from "../core/algorithms/breakdown/index.js";
import { TOTAL_METRIC_KEY } from "../core/algorithms/types.js";
import { SIGMA_METRIC_KEY } from "../wire/sigmaScore.js";

export type MetricDirection = "higher-is-better" | "lower-is-better";

/** Thrown by the STRICT accessor (`metricDirection`) for a name nobody declared. Never thrown by the lenient `metricDirectionOrDefault`. */
export class UndeclaredMetricDirectionError extends Error {
  constructor(metricName: string) {
    super(
      `metricDirection: "${metricName}" has no declared direction -- every published metric must declare "higher-is-better" or "lower-is-better"`
    );
    this.name = "UndeclaredMetricDirectionError";
  }
}

/** Built from every registered breakdown season, so a new season is covered automatically. */
const DIRECTION_BY_METRIC_NAME = new Map<string, MetricDirection>();
for (const season of BREAKDOWN_REGISTERED_SEASONS) {
  for (const name of componentMapForSeason(season).components) {
    DIRECTION_BY_METRIC_NAME.set(name, "higher-is-better");
  }
}
DIRECTION_BY_METRIC_NAME.set(TOTAL_METRIC_KEY, "higher-is-better");
for (const key of Object.values(COMPONENT_GROUP_METRIC_KEYS)) {
  DIRECTION_BY_METRIC_NAME.set(key, "higher-is-better");
}
/**
 * Deliberate: inconsistency could be seen as two sided, but for tiers "more consistent is
 * better" is the owner's decision. Do not make this two sided.
 */
DIRECTION_BY_METRIC_NAME.set(SIGMA_METRIC_KEY, "lower-is-better");

/** Strict: throws on an undeclared name. */
export function metricDirection(metricName: string): MetricDirection {
  const direction = DIRECTION_BY_METRIC_NAME.get(metricName);
  if (direction === undefined) throw new UndeclaredMetricDirectionError(metricName);
  return direction;
}

/**
 * Lenient: an undeclared name reads higher is better. The publish path (`percentiles.ts`)
 * uses this, since a throw there would crash a publish mid run.
 */
export function metricDirectionOrDefault(metricName: string): MetricDirection {
  return DIRECTION_BY_METRIC_NAME.get(metricName) ?? "higher-is-better";
}

/** `100 - p` is exact for lower is better under the mid rank convention of `percentileRanks`. */
export function goodnessPercentile(rawPercentile: number, direction: MetricDirection): number {
  return direction === "higher-is-better" ? rawPercentile : 100 - rawPercentile;
}

/** The names declared lower is better, for the test that pins them. */
export function lowerIsBetterMetricKeys(): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const [name, direction] of DIRECTION_BY_METRIC_NAME) {
    if (direction === "lower-is-better") keys.add(name);
  }
  return keys;
}
