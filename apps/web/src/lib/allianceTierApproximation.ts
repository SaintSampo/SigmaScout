import { tierFromCuts } from "../../../../packages/harness/tierCuts.js";
import type { Tier } from "./tiers";
import { TOTAL_KEY } from "./metricKeys";
import type { SeasonTierCuts } from "../../../../packages/harness/pageArtifacts.js";

/**
 * An estimated tier for an alliance's combined total: a third of it, ranked
 * against the season's single team cuts. A sum has no published percentile, so
 * every caller must label this as approximate.
 */

/** Returns "common" explicitly so its ring draws, and `undefined` with no Total cuts. No fallback. */
export function estimateCombinedTier(combinedValue: number, tierCuts: SeasonTierCuts | undefined): Tier | undefined {
  return tierFromCuts(tierCuts?.[TOTAL_KEY], combinedValue / 3);
}
