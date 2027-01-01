/**
 * Rounding for published artifacts only. Never call it on the scoring path or anything a committed
 * digest hashes: a digest must reproduce bitwise from unrounded input.
 *
 * Integer fields (RP counts, rank, week, records) and `sortTime` are not rounded; rounding a
 * timestamp could reorder matches.
 */

/** Decimals per field class. */
export const ROUNDING_RULE = {
  metric: 2,
  score: 2,
  probability: 4,
  pmf: 5,
  variance: 4,
  /** Matches the precision in `colour-and-tiers.md`. */
  percentile: 1,
  /** TBA's own Ranking Score, so a change to `metric` precision cannot move it. */
  rankingPoints: 2,
} as const;

export class NonFiniteRoundError extends Error {
  constructor(value: number, decimals: number) {
    super(`roundTo: refusing to round a non-finite value (${value}) to ${decimals} decimals`);
    this.name = "NonFiniteRoundError";
  }
}

/**
 * Shifts the decimal point by editing the exponent. JS prints very small and very large numbers in
 * exponential form (`"1e-8"`), so appending a second `e` would parse as NaN.
 */
function shiftDecimalPoint(magnitude: number, exponentDelta: number): number {
  const str = magnitude.toString();
  const eIndex = str.indexOf("e");
  if (eIndex === -1) {
    return Number(`${str}e${exponentDelta}`);
  }
  const mantissa = str.slice(0, eIndex);
  const existingExponent = Number.parseInt(str.slice(eIndex + 1), 10);
  return Number(`${mantissa}e${existingExponent + exponentDelta}`);
}

/**
 * Rounds half away from zero, unlike `Math.round`, so a value and its negation round alike. It shifts
 * the decimal string rather than multiplying, because `1.005 * 100` is 100.49999999999999.
 */
export function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) {
    throw new NonFiniteRoundError(value, decimals);
  }
  const sign = value < 0 ? -1 : 1;
  const magnitude = Math.abs(value);
  const shifted = shiftDecimalPoint(magnitude, decimals);
  const roundedShifted = Math.round(shifted);
  const rounded = shiftDecimalPoint(roundedShifted, -decimals);
  return sign * rounded;
}

/** Display metrics: team metric values, component means and variances, scores. */
export function roundMetric(value: number): number {
  return roundTo(value, ROUNDING_RULE.metric);
}

/** Win probabilities (`pRedWin`). */
export function roundProbability(value: number): number {
  return roundTo(value, ROUNDING_RULE.probability);
}

/**
 * Rounds each entry, then adds the leftover `1 - sum` to the largest entry (lowest index on a tie),
 * so the pmf still sums to 1. Deterministic, so two publish runs agree.
 */
export function roundPmf(pmf: readonly number[]): number[] {
  if (pmf.length === 0) {
    throw new Error("roundPmf: an empty array is never a valid distribution");
  }
  const rounded = pmf.map((entry) => roundTo(entry, ROUNDING_RULE.pmf));
  const sum = rounded.reduce((total, v) => total + v, 0);
  const residual = roundTo(1 - sum, ROUNDING_RULE.pmf);

  let largestIndex = 0;
  let largestValue = rounded[0] as number;
  for (let i = 1; i < rounded.length; i++) {
    const candidate = rounded[i] as number;
    if (candidate > largestValue) {
      largestIndex = i;
      largestValue = candidate;
    }
  }

  rounded[largestIndex] = roundTo(largestValue + residual, ROUNDING_RULE.pmf);
  return rounded;
}
