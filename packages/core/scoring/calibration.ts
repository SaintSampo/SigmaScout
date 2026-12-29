/** Reliability diagram binning. */
import { outcomeTarget, type MatchOutcome } from "./brier.js";

export interface CalibrationPrediction {
  /** Red win probability in [0, 1]. */
  pRedWin: number;
  actualWinner: MatchOutcome;
}

export interface CalibrationBin {
  binStart: number;
  binEnd: number;
  /** `null` when the bin is empty. */
  meanPredicted: number | null;
  observedFrequency: number | null;
  count: number;
}

const DEFAULT_BIN_COUNT = 10;

/**
 * Bins predictions into equal width bins over [0, 1]. A value on a boundary goes
 * to the upper bin; 1.0 goes to the last bin.
 */
export function calibrationBins(
  predictions: readonly CalibrationPrediction[],
  binCount: number = DEFAULT_BIN_COUNT
): CalibrationBin[] {
  if (!Number.isInteger(binCount) || binCount <= 0) {
    throw new Error(`calibrationBins: binCount must be a positive integer, got ${binCount}`);
  }

  const accumulators = Array.from({ length: binCount }, () => ({
    predictedSum: 0,
    outcomeSum: 0,
    count: 0,
  }));

  for (const prediction of predictions) {
    const idx = Math.min(binCount - 1, Math.floor(prediction.pRedWin * binCount));
    const bin = accumulators[idx]!;
    bin.predictedSum += prediction.pRedWin;
    bin.outcomeSum += outcomeTarget(prediction.actualWinner);
    bin.count += 1;
  }

  return accumulators.map((bin, i) => ({
    binStart: i / binCount,
    binEnd: (i + 1) / binCount,
    meanPredicted: bin.count > 0 ? bin.predictedSum / bin.count : null,
    observedFrequency: bin.count > 0 ? bin.outcomeSum / bin.count : null,
    count: bin.count,
  }));
}
