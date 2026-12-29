/**
 * Turns a published value into its rarity tier from three cut points alone.
 * `percentiles.ts` builds the cuts; the web app evaluates them here.
 *
 * Browser safe: import only `roundMetric` and types. Never add `zod` or the
 * build side modules.
 *
 * Round the query with `roundMetric` before comparing. The published tier is a
 * monotone step function of the rounded value, so this matches it exactly;
 * comparing an unrounded value can fall on the wrong side of a cut.
 */
import { roundMetric } from "./rounding.js";
import type { SeasonTierCutEntry } from "./pageArtifacts.js";

/** Rarity tiers, ascending. Declared here; `apps/web/src/lib/tiers.ts` re-exports it. */
export type Tier = "common" | "rare" | "epic" | "legendary";

/**
 * `entry.cuts` is `[rare, epic, legendary]`, the first value reaching each band;
 * below Rare is Common. With `entry.lower` (lower is better) the comparison
 * flips and `cuts` is descending. `undefined` when either argument is missing.
 */
export function tierFromCuts(entry: SeasonTierCutEntry | undefined, value: number | undefined): Tier | undefined {
  if (entry === undefined || value === undefined) return undefined;
  const rounded = roundMetric(value);
  const [rare, epic, legendary] = entry.cuts;
  if (entry.lower === true) {
    if (rounded <= legendary) return "legendary";
    if (rounded <= epic) return "epic";
    if (rounded <= rare) return "rare";
    return "common";
  }
  if (rounded >= legendary) return "legendary";
  if (rounded >= epic) return "epic";
  if (rounded >= rare) return "rare";
  return "common";
}
