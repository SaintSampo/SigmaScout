// The shared `AllianceRpMoments` fixture builders. Not a `*.test.ts` file:
// importing a test file would register its tests a second time.
import { allianceBonusRpPmf, emptyMarginalResolutionTally } from "./analyticPmf.js";
import type { AllianceRpMoments } from "./moments.js";
import type { RpRuleModule } from "./constants.js";

/**
 * A diagonal `AllianceRpMoments`, the shape `momentsFor` produces. Threshold
 * variables not in `values` default to mean 0 and variance 0.
 */
export function buildRuleModuleMoments(
  ruleModule: RpRuleModule,
  values: Readonly<Record<string, { mean: number; variance: number }>>,
  scoreMean = 100,
  scoreVariance = 50
): AllianceRpMoments {
  const variableNames = ruleModule.thresholdVariables.map((v) => v.name);
  const meanVector = variableNames.map((name) => values[name]?.mean ?? 0);
  const varianceBlock = variableNames.map((_, i) => variableNames.map((_, j) => (i === j ? values[variableNames[i]!]?.variance ?? 0 : 0)));
  return {
    variableNames,
    meanVector,
    varianceBlock,
    scoreMean,
    scoreVariance,
    scoreCrossCovariance: variableNames.map(() => 0),
  };
}

// The grid builder for `analyticPmfGolden.json`.

/** Bump only when the grid's shape changes, never to fix a red test. */
export const GOLDEN_GRID_VERSION = 1;

/** Real TBA event types, one per event tier. */
export const GOLDEN_EVENT_TYPES = [0, 2, 3] as const;

/** Wide range so no season's grid saturates at 0 or 1 everywhere. */
export const GOLDEN_SCALES = [3, 10, 30, 100, 300] as const;

/** One (season, eventType, pattern) cell of the golden grid. */
export interface BonusPmfGoldenRow {
  readonly pattern: string;
  readonly bonusProbabilities: readonly number[];
  readonly pmf: readonly number[];
  readonly tally: { readonly gaussian: number; readonly degenerate: number; readonly fallbacks: number };
}

/** Rows whose numbers move with their inputs. The zero variance and non finite patterns give exact 0 or 1 and are excluded. */
export function isNumericLadderPattern(pattern: string): boolean {
  return pattern.startsWith("scale-") || pattern === "asym-30";
}

/** The eight moment patterns, before `meanScale`. */
function goldenPatterns(ruleModule: RpRuleModule): readonly { pattern: string; values: Record<string, { mean: number; variance: number }> }[] {
  const names = ruleModule.thresholdVariables.map((v) => v.name);
  const patterns: { pattern: string; values: Record<string, { mean: number; variance: number }> }[] = [];

  for (const s of GOLDEN_SCALES) {
    const values: Record<string, { mean: number; variance: number }> = {};
    for (const name of names) values[name] = { mean: s, variance: (s / 4) ** 2 + 1 };
    patterns.push({ pattern: `scale-${s}`, values });
  }

  // Unequal means, so a swapped divisor or reordered sum cannot cancel out.
  {
    const values: Record<string, { mean: number; variance: number }> = {};
    names.forEach((name, i) => {
      values[name] = { mean: (30 * (i + 1)) / (i + 2), variance: (i + 2) * 3 };
    });
    patterns.push({ pattern: "asym-30", values });
  }

  // Zero variance resolves degenerate at the mean.
  {
    const values: Record<string, { mean: number; variance: number }> = {};
    for (const name of names) values[name] = { mean: 30, variance: 0 };
    patterns.push({ pattern: "zero-variance", values });
  }

  // Only variable 0 is non finite, so a multi term clause mixes degenerate and Gaussian.
  {
    const values: Record<string, { mean: number; variance: number }> = {};
    names.forEach((name, i) => {
      values[name] = i === 0 ? { mean: Number.NaN, variance: 1 } : { mean: 30, variance: 9 };
    });
    patterns.push({ pattern: "non-finite", values });
  }

  return patterns;
}

/**
 * One (season, eventType) grid, with a fresh tally per row. `meanScale`
 * multiplies means only. Throws are not caught: they are real findings.
 */
export function buildBonusPmfGoldenRows(ruleModule: RpRuleModule, eventType: number, meanScale = 1): BonusPmfGoldenRow[] {
  return goldenPatterns(ruleModule).map(({ pattern, values }) => {
    const scaled: Record<string, { mean: number; variance: number }> = {};
    for (const [name, v] of Object.entries(values)) scaled[name] = { mean: v.mean * meanScale, variance: v.variance };
    const moments = buildRuleModuleMoments(ruleModule, scaled);
    const tally = emptyMarginalResolutionTally();
    const result = allianceBonusRpPmf(moments, ruleModule, eventType, tally);
    return {
      pattern,
      bonusProbabilities: [...result.bonusProbabilities],
      pmf: [...result.pmf],
      tally: { gaussian: tally.gaussian, degenerate: tally.degenerate, fallbacks: tally.fallbacks },
    };
  });
}
