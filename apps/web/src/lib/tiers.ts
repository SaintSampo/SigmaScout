/**
 * Percentile (0 to 100) to rarity tier: Common [0, 50), Rare [50, 75),
 * Epic [75, 95), Legendary [95, 100].
 */

import { publishedTierForPercentile, type SeasonTierCuts } from "../../../../packages/harness/pageArtifacts.js";
import { tierFromCuts, type Tier } from "../../../../packages/harness/tierCuts.js";

export type { Tier };

export interface TierBand {
  tier: Tier;
  /** Inclusive lower percentile bound. */
  min: number;
  /** Exclusive, except Legendary's 100. */
  max: number;
  label: string;
}

/** Ascending. `TierKeyRow` draws the key from this. */
export const TIER_BANDS: readonly TierBand[] = [
  { tier: "common", min: 0, max: 50, label: "Common" },
  { tier: "rare", min: 50, max: 75, label: "Rare" },
  { tier: "epic", min: 75, max: 95, label: "Epic" },
  { tier: "legendary", min: 95, max: 100, label: "Legendary" },
];

/**
 * Uses the publisher's own cuts so the two cannot disagree. The published
 * field omits Common to save bytes; this returns it, so Common still gets its
 * ring. Out of range input returns undefined: clamping would hide a pipeline bug.
 */
export function tierForPercentile(percentile: number | undefined): Tier | undefined {
  if (percentile === undefined) return undefined;
  if (percentile < 0 || percentile > 100) return undefined;
  return publishedTierForPercentile(percentile) ?? "common";
}

/**
 * The published percentile wins. Without one (a live tick writes new values but
 * no percentile) the tier comes from `tierCuts`. Never make up a percentile
 * number from the cuts.
 */
export function resolveMetricTier(
  entry: { readonly value?: number; readonly percentile?: number } | undefined,
  metricName: string,
  tierCuts: SeasonTierCuts | undefined
): Tier | undefined {
  if (entry === undefined) return undefined;
  if (entry.percentile !== undefined) return tierForPercentile(entry.percentile);
  return tierFromCuts(tierCuts?.[metricName], entry.value);
}
