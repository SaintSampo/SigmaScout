/**
 * The seam between a rating algorithm and the RP layer. A diagonal
 * `varianceBlock` and zero `scoreCrossCovariance` assume independence, which is
 * probably false. Supply them on purpose, not by default.
 */

/** One alliance's predicted RP moments. */
export interface AllianceRpMoments {
  /** In `ruleModule.thresholdVariables` order; the other arrays use this order. */
  readonly variableNames: readonly string[];
  readonly meanVector: readonly number[];
  readonly varianceBlock: readonly (readonly number[])[];
  /** From the algorithm's `predict`, not recomputed here. */
  readonly scoreMean: number;
  /** This alliance's own, not a combined figure for both. */
  readonly scoreVariance: number;
  readonly scoreCrossCovariance: readonly number[];
}
