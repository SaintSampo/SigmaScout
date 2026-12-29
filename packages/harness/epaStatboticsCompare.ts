/**
 * Pure statistics comparing our EPA with published Statbotics numbers. No fetch or corpus, so
 * it tests on synthetic data; `scripts/epaVsStatbotics.ts` is the driver.
 */
import { isDemoTeamKey, DEMO_PSEUDO_TEAM_KEY } from "../core/algorithms/demoTeams.js";
import { mulberry32 } from "../core/algorithms/simulation/rankSimulation.js";

export class EmptyJoinError extends Error {
  constructor(reason: string) {
    super(`compareSeason: ${reason}`);
    this.name = "EmptyJoinError";
  }
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function assertPaired(a: readonly number[], b: readonly number[], fnName: string): void {
  if (a.length !== b.length || a.length === 0) {
    throw new Error(`${fnName}: both series must be equal-length and non-empty (got ${a.length} and ${b.length})`);
  }
}

/**
 * OLS slope of `ours` on `theirs` (not the reverse). Below 1 means our values are compressed
 * relative to Statbotics.
 */
export function ordinaryLeastSquaresSlope(ours: readonly number[], theirs: readonly number[]): number {
  assertPaired(ours, theirs, "ordinaryLeastSquaresSlope");
  const meanOurs = mean(ours);
  const meanTheirs = mean(theirs);
  let covariance = 0;
  let varianceTheirs = 0;
  for (let i = 0; i < ours.length; i++) {
    const dx = theirs[i]! - meanTheirs;
    const dy = ours[i]! - meanOurs;
    covariance += dx * dy;
    varianceTheirs += dx * dx;
  }
  return covariance / varianceTheirs;
}

/** Pearson correlation. */
export function pearson(xs: readonly number[], ys: readonly number[]): number {
  assertPaired(xs, ys, "pearson");
  const meanX = mean(xs);
  const meanY = mean(ys);
  let numerator = 0;
  let denomX = 0;
  let denomY = 0;
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i]! - meanX;
    const dy = ys[i]! - meanY;
    numerator += dx * dy;
    denomX += dx * dx;
    denomY += dy * dy;
  }
  return numerator / Math.sqrt(denomX * denomY);
}

/** Mean absolute difference, in points. */
export function meanAbsoluteDifference(ours: readonly number[], theirs: readonly number[]): number {
  assertPaired(ours, theirs, "meanAbsoluteDifference");
  let total = 0;
  for (let i = 0; i < ours.length; i++) total += Math.abs(ours[i]! - theirs[i]!);
  return total / ours.length;
}

/** Sample (n - 1) standard deviation, `undefined` below 2 values. */
export function sampleStandardDeviation(values: readonly number[]): number | undefined {
  if (values.length < 2) return undefined;
  const m = mean(values);
  const sumSquares = values.reduce((sum, v) => sum + (v - m) ** 2, 0);
  return Math.sqrt(sumSquares / (values.length - 1));
}

export interface OurTeamValue {
  readonly teamKey: string;
  readonly value: number;
}

export interface TheirTeamRow {
  readonly teamKey: string;
  readonly value: number;
  /** Statbotics `record.count`, used by the `minMatches` filter. */
  readonly matchCount: number;
}

export interface TeamPair {
  readonly teamKey: string;
  readonly ours: number;
  readonly theirs: number;
  readonly theirMatchCount: number;
}

export interface JoinResult {
  /** After demo key exclusion, before the join. */
  readonly ourCount: number;
  /** After demo exclusion and `minMatches`, before the join. */
  readonly theirCount: number;
  readonly joinedCount: number;
  readonly pairs: readonly TeamPair[];
}

function isComparableTeamKey(teamKey: string): boolean {
  return !isDemoTeamKey(teamKey) && teamKey !== DEMO_PSEUDO_TEAM_KEY;
}

/** Inner joins on `teamKey`, dropping demo keys from both sides. `minMatches` filters on Statbotics' count. */
export function joinTeams(ours: readonly OurTeamValue[], theirs: readonly TheirTeamRow[], minMatches?: number): JoinResult {
  const ourFiltered = ours.filter((o) => isComparableTeamKey(o.teamKey));
  const theirFiltered = theirs
    .filter((t) => isComparableTeamKey(t.teamKey))
    .filter((t) => minMatches === undefined || t.matchCount >= minMatches);

  const ourByKey = new Map(ourFiltered.map((o) => [o.teamKey, o.value]));
  const pairs: TeamPair[] = [];
  for (const their of theirFiltered) {
    const ourValue = ourByKey.get(their.teamKey);
    if (ourValue === undefined) continue;
    pairs.push({ teamKey: their.teamKey, ours: ourValue, theirs: their.value, theirMatchCount: their.matchCount });
  }

  return {
    ourCount: ourFiltered.length,
    theirCount: theirFiltered.length,
    joinedCount: pairs.length,
    pairs,
  };
}

export interface CompareSeasonOptions {
  readonly minMatches?: number;
}

export interface SeasonComparison {
  readonly season: number;
  readonly minMatches?: number;
  readonly ourCount: number;
  readonly theirCount: number;
  readonly joinedCount: number;
  readonly ordinaryLeastSquaresSlope: number;
  readonly pearson: number;
  readonly meanAbsoluteDifference: number;
  readonly ourStandardDeviation: number | undefined;
  readonly theirStandardDeviation: number | undefined;
  readonly pairs: readonly TeamPair[];
}

/** Throws on an empty join rather than report vacuous agreement. */
export function compareSeason(
  season: number,
  ours: readonly OurTeamValue[],
  theirs: readonly TheirTeamRow[],
  options: CompareSeasonOptions = {}
): SeasonComparison {
  const join = joinTeams(ours, theirs, options.minMatches);
  if (join.joinedCount === 0) {
    throw new EmptyJoinError(
      `season ${season} joined zero teams (minMatches=${options.minMatches ?? "none"}, ourCount=${join.ourCount}, theirCount=${join.theirCount})`
    );
  }
  const ourValues = join.pairs.map((p) => p.ours);
  const theirValues = join.pairs.map((p) => p.theirs);
  return {
    season,
    minMatches: options.minMatches,
    ourCount: join.ourCount,
    theirCount: join.theirCount,
    joinedCount: join.joinedCount,
    ordinaryLeastSquaresSlope: ordinaryLeastSquaresSlope(ourValues, theirValues),
    pearson: pearson(ourValues, theirValues),
    meanAbsoluteDifference: meanAbsoluteDifference(ourValues, theirValues),
    ourStandardDeviation: sampleStandardDeviation(ourValues),
    theirStandardDeviation: sampleStandardDeviation(theirValues),
    pairs: join.pairs,
  };
}

export interface ToleranceBand {
  readonly min: number;
  readonly max: number;
}

export interface ToleranceViolation {
  readonly statistic: string;
  readonly value: number;
  readonly band: ToleranceBand;
}

/** Statistics outside their inclusive band. A missing statistic is a violation (`NaN`), not skipped. */
export function checkAgainstTolerance(
  measured: Readonly<Record<string, number>>,
  bands: Readonly<Record<string, ToleranceBand>>
): ToleranceViolation[] {
  const violations: ToleranceViolation[] = [];
  for (const [statistic, band] of Object.entries(bands)) {
    const value = measured[statistic];
    if (value === undefined) {
      violations.push({ statistic, value: Number.NaN, band });
      continue;
    }
    if (value < band.min || value > band.max) {
      violations.push({ statistic, value, band });
    }
  }
  return violations;
}

export interface SpotCheckOptions {
  readonly seed: number;
  readonly topCount?: number;
  readonly sampleCount?: number;
}

/** The top `topCount` teams by Statbotics value plus a seeded sample of the rest, so reruns name the same teams. */
export function selectSpotCheckTeams(pairs: readonly TeamPair[], options: SpotCheckOptions): TeamPair[] {
  const topCount = options.topCount ?? 15;
  const sampleCount = options.sampleCount ?? 15;

  const sortedByTheirs = [...pairs].sort((a, b) => b.theirs - a.theirs);
  const top = sortedByTheirs.slice(0, topCount);
  const topKeys = new Set(top.map((p) => p.teamKey));
  const remaining = pairs.filter((p) => !topKeys.has(p.teamKey));

  const rng = mulberry32(options.seed);
  const shuffled = [...remaining];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = shuffled[i]!;
    shuffled[i] = shuffled[j]!;
    shuffled[j] = tmp;
  }

  return [...top, ...shuffled.slice(0, sampleCount)];
}
