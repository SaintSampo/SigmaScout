/** The math behind the calibration cards. Validity comes from `validCalibrationPoints`; do not add a second filter. */
import { validCalibrationPoints, type CalibrationPoint } from "./calibrationSeries.js";
import type { CompareSlice } from "./calibrationSeries.js";

/** Below this count a bin is tagged "small sample". */
export const SPARSE_N = 30;

/** The headline uses the bin whose mean prediction is closest to this. */
export const HEADLINE_ANCHOR = 0.7;

export interface CalibrationCardRow {
  /** e.g. "70–80%". */
  readonly rangeLabel: string;
  /** Null for a bin with no matches. It still renders. */
  readonly point: CalibrationPoint | null;
}

export interface CalibrationCardModel {
  /** The headline bin, or null when there are no valid bins. */
  readonly headline: CalibrationPoint | null;
  /** One row per published bin, empties included. */
  readonly rows: readonly CalibrationCardRow[];
  /** Largest |observed minus predicted| across valid bins (0 when none). */
  readonly maxAbsDeviation: number;
}

export function fmtPct(x: number, decimals = 0): string {
  return (x * 100).toFixed(decimals);
}

/** The smallest multiple of `step` at or above `v`, at least one `step`. */
export function niceCeil(v: number, step: number): number {
  return Math.max(step, Math.ceil(v / step) * step);
}

function rangeLabel(binStart: number, binEnd: number): string {
  return `${Math.round(binStart * 100)}–${Math.round(binEnd * 100)}%`;
}

export function buildCalibrationCard(slice: Pick<CompareSlice, "calibrationBins">): CalibrationCardModel {
  const valid = validCalibrationPoints(slice);
  const byKey = new Map(valid.map((p) => [`${p.binStart}`, p]));

  const headline =
    valid.length === 0
      ? null
      : [...valid].sort((a, b) => Math.abs(a.meanPredicted - HEADLINE_ANCHOR) - Math.abs(b.meanPredicted - HEADLINE_ANCHOR))[0]!;

  const rows: CalibrationCardRow[] = slice.calibrationBins.map((bin) => ({
    rangeLabel: rangeLabel(bin.binStart, bin.binEnd),
    point: byKey.get(`${bin.binStart}`) ?? null,
  }));

  const maxAbsDeviation = valid.reduce((m, p) => Math.max(m, Math.abs(p.observedFrequency - p.meanPredicted)), 0);

  return { headline, rows, maxAbsDeviation };
}

export function cardHeadlineSentence(algorithmLabel: string, headline: CalibrationPoint): string {
  return `When ${algorithmLabel} put red’s win chance at about ${fmtPct(headline.meanPredicted)}%, red actually won ${fmtPct(headline.observedFrequency)}% of the time, across ${headline.count.toLocaleString("en-US")} matches.`;
}
