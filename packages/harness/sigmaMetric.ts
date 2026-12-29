/**
 * The percentile behind a published per robot consistency metric (SPR's `sigma`). A team is ranked
 * against teams of similar rating, so the tier means "unusually consistent for a robot this good".
 *
 * A mid rank inside the window is used because the figure's spread grows with rating, so subtracting
 * a window median would not be fair. Residuals from an OLS line over the window are ranked, so the
 * window's own trend does not decide ranks. A rank ignores any shift of the whole window, so one
 * outlier moves only its own rank.
 *
 * Rating axis: the last official match Total, which the Teams page prints beside the tier, else the
 * season final Total. The published Sigma value stays season final.
 *
 * Edges: the window is symmetric about the team when its half width can reach the floor. Otherwise a
 * floor sized window is shifted inward, so the top and bottom 5 teams are not centred in theirs.
 */
import { TOTAL_METRIC_KEY, type TeamMetrics } from "../core/algorithms/types.js";
import { goodnessPercentile, metricDirection } from "./metricDirection.js";
import { percentileRanks } from "./percentiles.js";

/**
 * Smallest half width of a window. 11 is the smallest window whose best member can clear the
 * Legendary cut of 95 (a window of 9 tops out at 94.4).
 */
export const SIGMA_WINDOW_MIN_HALF_WIDTH = 5;

function mean(values: readonly number[]): number {
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

/**
 * The `[start, end)` slice of the rating sorted pool that team `i` is ranked in. Symmetric about `i`
 * when possible; otherwise the floor sized window shifted inward, still containing `i`.
 */
export function sigmaWindowIndices(n: number, i: number, halfWindow: number): { start: number; end: number } {
  const halfWidth = Math.min(halfWindow, i, n - 1 - i);
  if (halfWidth >= SIGMA_WINDOW_MIN_HALF_WIDTH) {
    return { start: i - halfWidth, end: i + halfWidth + 1 };
  }
  const floorSize = Math.min(n, 2 * SIGMA_WINDOW_MIN_HALF_WIDTH + 1);
  let start = i - SIGMA_WINDOW_MIN_HALF_WIDTH;
  let end = start + floorSize; // exclusive
  if (start < 0) {
    end -= start;
    start = 0;
  }
  if (end > n) {
    start -= end - n;
    end = n;
  }
  start = Math.max(0, start);
  return { start, end };
}

/**
 * Each eligible team's direction unaware percentile inside its window. Eligible means it has both a
 * value and a rating. `O(n * w log w)`, once per algorithm and season.
 */
export function sigmaWindowRankByTeam(
  valueByTeam: ReadonlyMap<string, number>,
  ratingByTeam: ReadonlyMap<string, number>,
  teamKeys: readonly string[]
): Map<string, number> {
  const eligible = teamKeys.filter((teamKey) => valueByTeam.has(teamKey) && ratingByTeam.has(teamKey));
  // The teamKey tie break is required: window membership at equal ratings decides percentiles, and a
  // publish must reproduce byte for byte.
  const sortedByRating = [...eligible].sort((a, b) => {
    const diff = ratingByTeam.get(a)! - ratingByTeam.get(b)!;
    return diff !== 0 ? diff : a.localeCompare(b);
  });
  const n = sortedByRating.length;
  const result = new Map<string, number>();
  if (n === 0) return result;

  const windowSize = Math.min(n, Math.max(25, Math.round(n / 20)));
  const halfWindow = Math.floor(windowSize / 2);

  for (let i = 0; i < n; i++) {
    const { start, end } = sigmaWindowIndices(n, i, halfWindow);
    const windowKeys = sortedByRating.slice(start, end);
    const windowRatings = windowKeys.map((teamKey) => ratingByTeam.get(teamKey)!);
    const windowValues = windowKeys.map((teamKey) => valueByTeam.get(teamKey)!);

    // OLS detrend over the window.
    const xbar = mean(windowRatings);
    const ybar = mean(windowValues);
    let sxx = 0;
    let sxy = 0;
    for (let k = 0; k < windowRatings.length; k++) {
      const dx = windowRatings[k]! - xbar;
      sxx += dx * dx;
      sxy += dx * (windowValues[k]! - ybar);
    }
    // sxx === 0 means equal ratings: slope 0, which ranks the raw values.
    const slope = sxx === 0 ? 0 : sxy / sxx;
    const residuals = windowValues.map((value, k) => value - (ybar + slope * (windowRatings[k]! - xbar)));

    const windowPercentiles = percentileRanks(residuals);
    const ownOffset = i - start;
    result.set(sortedByRating[i]!, windowPercentiles[ownOffset]!);
  }
  return result;
}

/** One team's published consistency entry. */
export interface SigmaMetricEntry {
  value: number;
  percentile: number;
}

/**
 * Computes the published consistency metric once per algorithm and season, so the teams row and the
 * team season artifact cannot disagree. A team missing a figure or a rating gets no entry, never a
 * zero. Rounding happens in the artifact builders.
 */
export function sigmaMetricByTeam(params: {
  valueByTeam: ReadonlyMap<string, number>;
  /** Primary rating axis: last official match Totals. */
  officialMetricsByTeam: TeamMetrics;
  /** Fallback: season final Totals. */
  seasonFinalMetricsByTeam: TeamMetrics;
  teamKeys: readonly string[];
  /** Whose declared direction to apply. */
  metricKey: string;
}): Record<string, SigmaMetricEntry> {
  const { valueByTeam, officialMetricsByTeam, seasonFinalMetricsByTeam, teamKeys, metricKey } = params;

  const ratingByTeam = new Map<string, number>();
  for (const teamKey of teamKeys) {
    const officialTotal = officialMetricsByTeam[teamKey]?.[TOTAL_METRIC_KEY]?.value;
    const total = officialTotal ?? seasonFinalMetricsByTeam[teamKey]?.[TOTAL_METRIC_KEY]?.value;
    if (total !== undefined) ratingByTeam.set(teamKey, total);
  }

  const eligible = teamKeys.filter((teamKey) => valueByTeam.has(teamKey) && ratingByTeam.has(teamKey));
  const result: Record<string, SigmaMetricEntry> = {};
  if (eligible.length === 0) return result;

  const rawPercentiles = sigmaWindowRankByTeam(valueByTeam, ratingByTeam, eligible);

  // Strict: an unknown key is a registry defect worth crashing on.
  const direction = metricDirection(metricKey);

  for (const teamKey of eligible) {
    result[teamKey] = {
      value: valueByTeam.get(teamKey)!,
      percentile: goodnessPercentile(rawPercentiles.get(teamKey)!, direction),
    };
  }
  return result;
}
