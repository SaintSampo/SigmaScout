/** Which calibration bins carry a usable measurement. A bin with no matches has null figures in the published data. */
import type { CompareArtifact } from "../../../../../packages/harness/pageArtifacts.js";

/** One algorithm, season and comp level. */
export type CompareSlice = CompareArtifact["slices"][number];

/** A bin with matches. `gap` is predicted minus observed, so positive means overconfident. */
export interface CalibrationPoint {
  readonly binStart: number;
  readonly binEnd: number;
  readonly meanPredicted: number;
  readonly observedFrequency: number;
  readonly count: number;
  readonly gap: number;
}

/** Keeps bins with matches and both figures. A sparse bin is never hidden, and an empty one is never given a made up value. */
export function validCalibrationPoints(slice: Pick<CompareSlice, "calibrationBins">): CalibrationPoint[] {
  const points: CalibrationPoint[] = [];
  for (const bin of slice.calibrationBins) {
    if (bin.count <= 0 || bin.meanPredicted === null || bin.observedFrequency === null) continue;
    points.push({
      binStart: bin.binStart,
      binEnd: bin.binEnd,
      meanPredicted: bin.meanPredicted,
      observedFrequency: bin.observedFrequency,
      count: bin.count,
      gap: bin.meanPredicted - bin.observedFrequency,
    });
  }
  return points;
}

/** Shown when there is no usable bin. */
export const NO_USABLE_BINS_SENTENCE = "Not enough matches to show a calibration result for this selection.";
