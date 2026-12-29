/**
 * The numbers behind a predicted points cell, and which form it takes. Returns
 * numbers only, no strings.
 *
 * Median form: median with a 10th to 90th percentile range. Chance form (the
 * lumpy categories: selection, playoffs, awards): chance of any points and the
 * typical amount when it happens. Those have a lump at zero, so a range says
 * little. The ranges are percentiles, never a standard deviation: do not label
 * them with the plus or minus glyph.
 */
import { continuousQuantile } from "../algorithms/simulation/continuousQuantile.js";

/** Thrown for a zero, negative or non-finite denominator, which would render as a plausible wrong number. */
export class InvalidDenominatorError extends Error {
  constructor(where: string, denominator: number) {
    super(`${where}: the denominator must be a positive finite number, got ${denominator}`);
    this.name = "InvalidDenominatorError";
  }
}

function assertDenominator(where: string, denominator: number): void {
  if (!Number.isFinite(denominator) || denominator <= 0) throw new InvalidDenominatorError(where, denominator);
}

/**
 * Thrown for a histogram with no mass. It would otherwise read as a sure chance
 * of points, since the chance is `1 - histogram[0] / denominator`.
 */
export class EmptyDistributionError extends Error {
  constructor(where: string, denominator: number) {
    super(
      `${where}: the histogram carries no mass at all against a denominator of ${String(denominator)} — ` +
        `an empty distribution has no chance and no median, and reporting one would print a confident number over nothing`
    );
    this.name = "EmptyDistributionError";
  }
}

function assertHasMass(where: string, histogram: ArrayLike<number>, denominator: number): void {
  let mass = 0;
  for (let i = 0; i < histogram.length; i++) mass += histogram[i]!;
  if (!(mass > 0)) throw new EmptyDistributionError(where, denominator);
}

/**
 * A continuous quantile on a points histogram (index is the point value). The
 * shared estimator treats index `i` as rank `i + 1`, hence the minus one.
 *
 * @param denominator What `histogram` sums to: the draw count, or 1 for a pmf.
 */
export function pointQuantile(histogram: ArrayLike<number>, p: number, denominator: number): number {
  assertDenominator("pointQuantile", denominator);
  return continuousQuantile(histogram, p, denominator) - 1;
}

/** The three percentiles of a median form cell. */
export interface PointPercentiles {
  readonly p10: number;
  readonly p50: number;
  readonly p90: number;
}

/** The 10th, 50th and 90th percentiles. */
export function pointPercentiles(histogram: ArrayLike<number>, denominator: number): PointPercentiles {
  assertDenominator("pointPercentiles", denominator);
  return {
    p10: pointQuantile(histogram, 0.1, denominator),
    p50: pointQuantile(histogram, 0.5, denominator),
    p90: pointQuantile(histogram, 0.9, denominator),
  };
}

/**
 * The same percentiles for a lumpy category, always a payout some run really
 * paid. The continuous estimator could return 6 where awards pay 0, 5 or 10.
 */
export function payoutPercentiles(histogram: ArrayLike<number>, denominator: number): PointPercentiles {
  assertDenominator("payoutPercentiles", denominator);
  assertHasMass("payoutPercentiles", histogram, denominator);
  const at = (share: number): number => {
    let seen = 0;
    let last = 0;
    for (let points = 0; points < histogram.length; points++) {
      const count = histogram[points]!;
      if (!(count > 0)) continue;
      last = points;
      seen += count;
      // Tolerance so a share landing exactly on a payout's edge does not slip to the next one.
      if (seen >= share * denominator - 1e-9) return points;
    }
    return last;
  };
  return { p10: at(0.1), p50: at(0.5), p90: at(0.9) };
}

/** One minus the mass at zero. Derived from the histogram so it cannot drift from it. */
export function chanceOfAnyPoints(histogram: ArrayLike<number>, denominator: number): number {
  assertDenominator("chanceOfAnyPoints", denominator);
  assertHasMass("chanceOfAnyPoints", histogram, denominator);
  const atZero = histogram.length > 0 ? histogram[0]! : 0;
  return 1 - atZero / denominator;
}

/** Median of the nonzero values only. `undefined`, not 0, when all mass is at zero. */
export function conditionalMedianGivenPoints(
  histogram: ArrayLike<number>,
  denominator: number
): number | undefined {
  assertDenominator("conditionalMedianGivenPoints", denominator);
  let mass = 0;
  const restricted = new Float64Array(histogram.length);
  for (let i = 1; i < histogram.length; i++) {
    const value = histogram[i]!;
    restricted[i] = value;
    mass += value;
  }
  if (mass <= 0) return undefined;
  return pointQuantile(restricted, 0.5, mass);
}

/** At or above this chance a cell prints its median instead of its chance. */
export const POINT_CELL_CHANCE_FORM_THRESHOLD = 0.995;

/** What a predicted points cell prints. */
export type PointCellSummary =
  | {
      readonly form: "chance";
      readonly chance: number;
      /** `undefined` when the chance is zero. */
      readonly conditionalMedian: number | undefined;
    }
  | {
      readonly form: "median";
      readonly percentiles: PointPercentiles;
    };

/** Picks the form for one points histogram. A chance of exactly zero keeps the chance form. */
export function pointCellSummary(histogram: ArrayLike<number>, denominator: number): PointCellSummary {
  assertDenominator("pointCellSummary", denominator);
  assertHasMass("pointCellSummary", histogram, denominator);
  const chance = chanceOfAnyPoints(histogram, denominator);
  if (chance >= POINT_CELL_CHANCE_FORM_THRESHOLD) {
    return { form: "median", percentiles: pointPercentiles(histogram, denominator) };
  }
  return { form: "chance", chance, conditionalMedian: conditionalMedianGivenPoints(histogram, denominator) };
}

/**
 * The chance of at least `threshold` points, for the Playoffs cell whose
 * milestone moves from top four to final to win. At 1 it equals
 * `chanceOfAnyPoints` (a test pins this).
 */
export function chanceOfAtLeast(histogram: ArrayLike<number>, denominator: number, threshold: number): number {
  assertDenominator("chanceOfAtLeast", denominator);
  assertHasMass("chanceOfAtLeast", histogram, denominator);
  if (!Number.isInteger(threshold) || threshold < 0) {
    throw new InvalidThresholdError("chanceOfAtLeast", threshold);
  }
  let atOrAbove = 0;
  for (let i = threshold; i < histogram.length; i++) atOrAbove += histogram[i]!;
  return atOrAbove / denominator;
}

/** Median of the values at or above `threshold`, or `undefined` when none. */
export function conditionalMedianGivenAtLeast(
  histogram: ArrayLike<number>,
  denominator: number,
  threshold: number
): number | undefined {
  assertDenominator("conditionalMedianGivenAtLeast", denominator);
  if (!Number.isInteger(threshold) || threshold < 0) {
    throw new InvalidThresholdError("conditionalMedianGivenAtLeast", threshold);
  }
  let mass = 0;
  const restricted = new Float64Array(histogram.length);
  for (let i = threshold; i < histogram.length; i++) {
    const value = histogram[i]!;
    restricted[i] = value;
    mass += value;
  }
  if (mass <= 0) return undefined;
  return pointQuantile(restricted, 0.5, mass);
}

/** The two numbers a threshold cell prints. */
export interface PointThresholdSummary {
  readonly threshold: number;
  readonly chance: number;
  /** `undefined` when no mass is at or above the threshold. */
  readonly conditionalMedian: number | undefined;
}

/** Both threshold numbers together. */
export function pointThresholdSummary(
  histogram: ArrayLike<number>,
  denominator: number,
  threshold: number
): PointThresholdSummary {
  return {
    threshold,
    chance: chanceOfAtLeast(histogram, denominator, threshold),
    conditionalMedian: conditionalMedianGivenAtLeast(histogram, denominator, threshold),
  };
}

/** Thrown for a threshold that is not a whole number of zero or more. */
export class InvalidThresholdError extends Error {
  constructor(where: string, threshold: number) {
    super(`${where}: the threshold must be a whole point count of zero or more, got ${String(threshold)}`);
    this.name = "InvalidThresholdError";
  }
}
