/**
 * Carries a team's EPA rating across a season boundary, in Statbotics' shape: 0.7 last year plus
 * 0.3 the year before, reverted 40% toward a rookie baseline, floored at 0. Their per season
 * post processing is left out.
 *
 * The incoming season's point scale is not known at the boundary, so both conversions here use the
 * outgoing season's. `epa.ts` rescales each team later, on first sight, with `epaCarryScale.ts`.
 * See `docs/models/epa-divergences.md` section 8.
 *
 * The constants stay at Statbotics' published values: they are the baseline the "beats EPA" claim
 * is measured against. They live here, not in `epa.ts`, to avoid an import cycle.
 */

/** Mean of Statbotics' normalized rating scale. Not points. */
export const EPA_NORM_MEAN = 1500;

/** Standard deviation of that scale. */
export const EPA_NORM_SD = 250;

/** How many `EPA_NORM_SD` below the mean a team with no history starts. */
export const EPA_INIT_PENALTY = 0.2;

/** Share of the way a carried rating moves toward the rookie baseline. */
export const EPA_MEAN_REVERSION = 0.4;

/** Weight of the last season when carrying. */
export const EPA_CARRY_LAST_YEAR_WEIGHT = 0.7;

/** Weight of the season before that. */
export const EPA_CARRY_PRIOR_YEAR_WEIGHT = 0.3;

/** The normalized rating of a team with no history: 1450. */
export const EPA_ROOKIE_BASELINE = EPA_NORM_MEAN - EPA_INIT_PENALTY * EPA_NORM_SD;

/**
 * The carried normalized rating. With only one season present that season is used alone, never
 * blended with 0. With none, the rookie baseline. All in normalized units.
 */
export function carryNormalizedRating(lastYear: number | null, yearBefore: number | null): number {
  if (lastYear === null && yearBefore === null) {
    return EPA_ROOKIE_BASELINE;
  }

  const blended =
    lastYear !== null && yearBefore !== null
      ? EPA_CARRY_LAST_YEAR_WEIGHT * lastYear + EPA_CARRY_PRIOR_YEAR_WEIGHT * yearBefore
      : (lastYear ?? yearBefore)!;

  return blended + EPA_MEAN_REVERSION * (EPA_ROOKIE_BASELINE - blended);
}

/** Normalized rating to points by z score, floored at 0. A zero `sd` puts everyone at the mean. */
export function normalizedToSeasonUnits(normalized: number, seasonScoreMean: number, seasonScoreSd: number): number {
  const zScore = seasonScoreSd > 0 ? (normalized - EPA_NORM_MEAN) / EPA_NORM_SD : 0;
  const points = seasonScoreMean + zScore * seasonScoreSd;
  return Math.max(0, points);
}

/** Population (not sample) mean and sd, as in `expandingStats.ts`. */
export function populationMeanSd(values: readonly number[]): { mean: number; sd: number } {
  if (values.length === 0) return { mean: 0, sd: 0 };
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  if (values.length < 2) return { mean, sd: 0 };
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return { mean, sd: Math.sqrt(variance) };
}

/** The inverse of `normalizedToSeasonUnits`. */
export function normalizedFromPoints(points: number, seasonScoreMean: number, seasonScoreSd: number): number {
  const zScore = seasonScoreSd > 0 ? (points - seasonScoreMean) / seasonScoreSd : 0;
  return EPA_NORM_MEAN + zScore * EPA_NORM_SD;
}

/** Normalized per-team ratings carried across the two seasons preceding a boundary. */
export interface EpaCarryoverPriorRatings {
  /** Normalized rating from the season immediately before the one being carried out of. */
  readonly lastSeason: ReadonlyMap<string, number>;
  /** Normalized rating from two seasons before the one being carried out of. */
  readonly yearBefore: ReadonlyMap<string, number>;
}

export interface EpaCarryoverInput {
  /** `fromSeason`'s final per-team point totals (summed across every learned component). */
  readonly teamTotals: ReadonlyMap<string, number>;
  /** Normalized ratings carried into `fromSeason` at its own boundary. */
  readonly priorSeasonRatings: EpaCarryoverPriorRatings;
}

export interface EpaCarryoverResult {
  /** Carried point totals for `toSeason`. */
  readonly teamPointTotals: ReadonlyMap<string, number>;
  /** Normalized ratings carried INTO `toSeason`, ready to feed the next boundary. */
  readonly priorSeasonRatings: EpaCarryoverPriorRatings;
}

/**
 * The boundary math. Teams with no history are left out and take the normal cold start in `epa.ts`.
 */
export function epaCarryover(input: EpaCarryoverInput): EpaCarryoverResult {
  const { mean, sd } = populationMeanSd([...input.teamTotals.values()]);

  const nextLastSeason = new Map<string, number>();
  for (const [team, points] of input.teamTotals) {
    nextLastSeason.set(team, normalizedFromPoints(points, mean, sd));
  }

  const carryWorthyTeams = new Set<string>([...nextLastSeason.keys(), ...input.priorSeasonRatings.lastSeason.keys()]);

  const teamPointTotals = new Map<string, number>();
  for (const team of carryWorthyTeams) {
    const lastYear = nextLastSeason.get(team) ?? null;
    const yearBefore = input.priorSeasonRatings.lastSeason.get(team) ?? null;
    const carried = carryNormalizedRating(lastYear, yearBefore);
    teamPointTotals.set(team, normalizedToSeasonUnits(carried, mean, sd));
  }

  return {
    teamPointTotals,
    priorSeasonRatings: {
      lastSeason: nextLastSeason,
      yearBefore: input.priorSeasonRatings.lastSeason,
    },
  };
}
