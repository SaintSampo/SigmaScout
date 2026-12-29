/**
 * The browser's win probability for any two rosters, from each team's published `total` and `sigma`.
 *
 * Variance is the plain sum of squared Sigma Scores. Never the display Match Band, which multiplies
 * by roster size: red and blue misses are correlated, so widening worsens Brier.
 *
 * This is not SPR's `predict()`, which uses internal state, so the two differ. The gap is measured by
 * `scripts/measureAllianceWinProbability.ts`; re-run it after any change to this formula.
 */
import { standardNormalCdf } from "../../rankingPoints/marginals.js";

/** Local literals to keep this file's imports minimal. A test checks they match the real keys. */
export const PRICING_TOTAL_KEY = "total";
export const PRICING_SIGMA_KEY = "sigma";

/** Same clamp as `spr.ts`, so comparisons with `pRedWin` are not skewed by it. */
export const ALLIANCE_WIN_PROBABILITY_EPSILON = 1e-6;

/** One roster member as the browser reads it off a published event artifact. */
export interface AllianceMemberRating {
  readonly teamKey: string;
  /** The rating in points. */
  readonly total: number | undefined;
  /** One standard deviation of the team's share of its alliance's miss. */
  readonly sigma: number | undefined;
}

export interface PublishedMetricValue {
  readonly value: number;
  readonly spread?: number;
}

/** All or nothing: summing only the known members would give a falsely narrow band. */
function rosterMoments(roster: readonly AllianceMemberRating[]): { mean: number; variance: number } | undefined {
  if (roster.length === 0) return undefined;
  let mean = 0;
  let variance = 0;
  for (const member of roster) {
    const total = member.total;
    const sigma = member.sigma;
    if (typeof total !== "number" || !Number.isFinite(total)) return undefined;
    if (typeof sigma !== "number" || !Number.isFinite(sigma)) return undefined;
    mean += total;
    variance += sigma * sigma;
  }
  return { mean, variance };
}

/**
 * Chance red beats blue: `z = (red total - blue total) / sqrt(sum of sigma^2)`, `p = Phi(z)`,
 * clamped. `undefined` when a member lacks data or the variance is not positive: zero spread means
 * no information, not certainty.
 */
export function allianceWinProbability(
  red: readonly AllianceMemberRating[],
  blue: readonly AllianceMemberRating[]
): number | undefined {
  const redMoments = rosterMoments(red);
  if (redMoments === undefined) return undefined;
  const blueMoments = rosterMoments(blue);
  if (blueMoments === undefined) return undefined;

  const combinedVariance = redMoments.variance + blueMoments.variance;
  if (!Number.isFinite(combinedVariance) || combinedVariance <= 0) return undefined;

  const z = (redMoments.mean - blueMoments.mean) / Math.sqrt(combinedVariance);
  if (!Number.isFinite(z)) return undefined;

  const eps = ALLIANCE_WIN_PROBABILITY_EPSILON;
  return Math.min(1 - eps, Math.max(eps, standardNormalCdf(z)));
}

/** Reads each team's `total` and `sigma` from published metrics. Missing values stay `undefined`. */
export function allianceRatingsFromMetrics(
  roster: readonly string[],
  metricsByTeam: {
    readonly [teamKey: string]: { readonly [component: string]: PublishedMetricValue | undefined } | undefined;
  }
): AllianceMemberRating[] {
  return roster.map((teamKey) => {
    const metrics = metricsByTeam[teamKey];
    return {
      teamKey,
      total: metrics?.[PRICING_TOTAL_KEY]?.value,
      sigma: metrics?.[PRICING_SIGMA_KEY]?.value,
    };
  });
}
