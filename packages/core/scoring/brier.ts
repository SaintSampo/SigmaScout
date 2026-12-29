/**
 * Brier score and winner accuracy. Edge cases:
 *   - `pRedWin === 0.5` on a decided match is a miss, not excluded. Excluding it
 *     would score a model that abstains on an easier set of matches.
 *   - A tie is left out of winner accuracy and scored 0.5 in Brier.
 *   - An empty set gives `null`, never 0 or `NaN` (which JSON cannot carry).
 */

export type MatchOutcome = "red" | "blue" | "tie";

export interface ScoredPrediction {
  /** Red win probability in [0, 1]. */
  pRedWin: number;
  actualWinner: MatchOutcome;
}

export interface ScoreSetResult {
  /** Mean squared error against the outcome target (0 = perfect). `null` iff `count === 0`. */
  brierScore: number | null;
  /** Share of non tie predictions that favored the winner. `null` if there are none. */
  winnerAccuracy: number | null;
  /** All predictions scored, ties and no calls included. */
  count: number;
  tieCount: number;
  /** Predictions of exactly 0.5. Still counted as misses. */
  noCallCount: number;
}

/** The Brier target: 1 red, 0 blue, 0.5 tie. */
export function outcomeTarget(actualWinner: MatchOutcome): number {
  if (actualWinner === "red") return 1;
  if (actualWinner === "blue") return 0;
  return 0.5;
}

/**
 * The correctness rule for one prediction, shared by every caller. `null` for an
 * actual tie, `false` for a 0.5 no call.
 */
export function accuracyCall(prediction: ScoredPrediction): boolean | null {
  if (prediction.actualWinner === "tie") return null;
  const favoredWinner: "red" | "blue" | null =
    prediction.pRedWin > 0.5 ? "red" : prediction.pRedWin < 0.5 ? "blue" : null;
  return favoredWinner !== null && favoredWinner === prediction.actualWinner;
}

const EMPTY_RESULT: ScoreSetResult = {
  brierScore: null,
  winnerAccuracy: null,
  count: 0,
  tieCount: 0,
  noCallCount: 0,
};

/** Brier score, winner accuracy and their counts. */
export function scoreSet(predictions: readonly ScoredPrediction[]): ScoreSetResult {
  const count = predictions.length;
  if (count === 0) return EMPTY_RESULT;

  let squaredErrorSum = 0;
  let tieCount = 0;
  let noCallCount = 0;
  let accuracyCorrect = 0;
  let accuracyDenominator = 0;

  for (const prediction of predictions) {
    const target = outcomeTarget(prediction.actualWinner);
    squaredErrorSum += (prediction.pRedWin - target) ** 2;

    const isTie = prediction.actualWinner === "tie";
    const isNoCall = prediction.pRedWin === 0.5;
    if (isTie) tieCount += 1;
    if (isNoCall) noCallCount += 1;

    const call = accuracyCall(prediction);
    if (call !== null) {
      accuracyDenominator += 1;
      if (call) accuracyCorrect += 1;
    }
  }

  return {
    brierScore: squaredErrorSum / count,
    winnerAccuracy: accuracyDenominator > 0 ? accuracyCorrect / accuracyDenominator : null,
    count,
    tieCount,
    noCallCount,
  };
}
