/**
 * For matches TBA published without a `score_breakdown`: split the total across components so the
 * match still updates state instead of being dropped or counted as zero.
 */
import type { ParsedComponents } from "./constants.js";

/** How much less a split value should count than a real one, for a noise model. A guess, not fitted. */
export const FALLBACK_NOISE_MULTIPLIER = 3;

/**
 * Splits `observedTotal` across `componentNames` in proportion to each predicted value. When every
 * prediction is 0 (cold start) the split is even, so the match is not dropped.
 */
export function distributeResidual(
  observedTotal: number,
  predictedComponents: ParsedComponents,
  componentNames: readonly string[]
): ParsedComponents {
  const result: ParsedComponents = Object.create(null) as ParsedComponents;
  if (componentNames.length === 0) return result;

  let predictedTotal = 0;
  for (const name of componentNames) {
    predictedTotal += predictedComponents[name] ?? 0;
  }

  if (predictedTotal === 0) {
    const uniformShare = observedTotal / componentNames.length;
    for (const name of componentNames) result[name] = uniformShare;
    return result;
  }

  for (const name of componentNames) {
    const predictedShare = predictedComponents[name] ?? 0;
    result[name] = observedTotal * (predictedShare / predictedTotal);
  }
  return result;
}
