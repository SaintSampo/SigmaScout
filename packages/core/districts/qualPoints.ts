/**
 * District qualification points from rank and field size, by the Admin Manual's
 * formula. Its constants are FIRST's rules, not tuning knobs.
 * `pointFormulas.reconciliation.test.ts` checks it against the corpus. Browser
 * safe, with a hand written `erfinv` to avoid a bundle dependency.
 */
import { maxEventPoints, type DistrictTier } from "./pointModel.js";

/** Thrown for `|x| >= 1`, so a non-finite value never reaches a published number. */
export class ErfInvDomainError extends Error {
  constructor(x: number) {
    super(`qualPoints: erfinv is undefined at ${x} — its argument must satisfy |x| < 1, refusing to return a non-finite value`);
    this.name = "ErfInvDomainError";
  }
}

/** Thrown for a rank and field size that cannot be a real ranking. */
export class InvalidRankInputError extends Error {
  constructor(message: string) {
    super(`qualPoints: ${message}`);
    this.name = "InvalidRankInputError";
  }
}

/** Inverse error function (Winitzki, a = 0.147). Its error is far inside the `Math.ceil` in `qualPoints`. */
export function erfinv(x: number): number {
  if (!Number.isFinite(x) || Math.abs(x) >= 1) throw new ErfInvDomainError(x);
  const a = 0.147;
  const ln1mx2 = Math.log(1 - x * x);
  const term1 = 2 / (Math.PI * a) + ln1mx2 / 2;
  const term2 = ln1mx2 / a;
  const sign = x < 0 ? -1 : 1;
  return sign * Math.sqrt(Math.sqrt(term1 * term1 - term2) - term1);
}

// The manual's three constants.
const SHAPE_CONSTANT = 1.07;
const POINT_SCALE = 10;
const POINT_OFFSET = 12;

/** Base (unweighted) qualification points for finishing `rank` of `fieldSize`. Never increases with rank. */
export function qualPoints(rank: number, fieldSize: number): number {
  if (!Number.isInteger(fieldSize)) throw new InvalidRankInputError(`fieldSize must be an integer, got ${fieldSize}`);
  if (fieldSize < 1) throw new InvalidRankInputError(`fieldSize must be at least 1, got ${fieldSize}`);
  if (!Number.isInteger(rank)) throw new InvalidRankInputError(`rank must be an integer, got ${rank}`);
  if (rank < 1) throw new InvalidRankInputError(`rank must be at least 1, got ${rank}`);
  if (rank > fieldSize) throw new InvalidRankInputError(`rank ${rank} exceeds fieldSize ${fieldSize}`);

  const val = (fieldSize - 2 * rank + 2) / (SHAPE_CONSTANT * fieldSize);
  return Math.ceil((erfinv(val) * POINT_SCALE) / erfinv(1 / SHAPE_CONSTANT) + POINT_OFFSET);
}

/**
 * 1 at `"district"`, the DCMP weight at `"dcmp"`. Derived from `pointModel.ts`'s
 * ceilings so the weight has one source; other modules should call this.
 */
export function districtTierWeight(season: number, tier: DistrictTier): number {
  if (tier === "district") {
    // Called for its throw on an unregistered season.
    maxEventPoints(season, "district");
    return 1;
  }
  const dcmpQual = maxEventPoints(season, "dcmp").qual;
  const districtQual = maxEventPoints(season, "district").qual;
  return dcmpQual / districtQual;
}

/** `qualPoints` at the tier's weight, as TBA reports `qual_points`. */
export function districtQualPoints(season: number, tier: DistrictTier, rank: number, fieldSize: number): number {
  return qualPoints(rank, fieldSize) * districtTierWeight(season, tier);
}
