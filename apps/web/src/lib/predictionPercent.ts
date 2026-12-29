/**
 * A probability as the whole percentage shown, clamped to 1 to 99: nothing
 * unplayed is certain. Display only; scoring uses the raw value.
 */
export const MAX_PREDICTION_PERCENT = 99;
export const MIN_PREDICTION_PERCENT = 1;

export function predictionPercent(probability: number): number {
  return Math.min(MAX_PREDICTION_PERCENT, Math.max(MIN_PREDICTION_PERCENT, Math.round(probability * 100)));
}

/**
 * A match row always names a winner, so a close match shows at least 51%. An
 * exact 0.5 (nothing known about either alliance) shows 50%. Bonus odds use
 * `predictionPercent`, where 50% is a real toss up.
 */
export const MIN_MATCH_CONFIDENCE_PERCENT = 51;

export function matchConfidencePercent(confidence: number): number {
  if (confidence === 0.5) return 50;
  return Math.max(MIN_MATCH_CONFIDENCE_PERCENT, predictionPercent(confidence));
}
