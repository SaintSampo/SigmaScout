/**
 * Geometry for the rank plot. Rank `r` is centred on `x(r)`; the bars, median
 * tick and band edges all use it, or the band drifts off the bars.
 */

import { PLOT_W as MATCH_PLOT_W } from "../components/team/matchAxis.js";

/** Same plot width as the match plots. */
export const PLOT_W = MATCH_PLOT_W;

/**
 * Pixel values, off the 4px scale on purpose. `BAND_OPACITY` equals the
 * percentage in `--sim-band-overlay` (theme.css; a test checks it). Never also
 * apply it as CSS opacity, or the band turns invisible.
 */
export const SIM_GEOMETRY = {
  ROW_PLOT_H: 40,
  HIST_BAR_MAX_H: 32,
  MEDIAN_TICK_W: 2,
  BAND_OPACITY: 0.18,
  BAND_MIN_W: 2,
  BAR_GAP: 1,
} as const;

/**
 * Rank to pixel. Accepts fractional ranks (quantile edges). `!(teamCount > 1)`
 * also catches NaN: a NaN CSS length is silently dropped, and a missing band
 * reads as certainty.
 */
export function x(rank: number, teamCount: number, plotW: number = PLOT_W): number {
  if (!(teamCount > 1)) return 0;
    // A band scale, not a point scale: rank r owns the slot [(r-1)/N, r/N] and
    // sits at its centre, so bars tile the axis and `x(0.5)` to `x(N+0.5)` spans
    // exactly the plot.
  return ((rank - 0.5) / teamCount) * plotW;
}

/** Histogram slot width. */
export function rankSlotWidth(teamCount: number, plotW: number = PLOT_W): number {
  if (!(teamCount >= 1)) return plotW;
  return plotW / teamCount;
}

/** Pixels from the plot cell's left edge. */
export interface RankMarkExtent {
  left: number;
  width: number;
}

/**
 * The 10th to 90th percentile band, clamped inside the plot so it cannot paint
 * over the next column, and at least `BAND_MIN_W` so it never vanishes.
 */
export function rankBandExtent(p10: number, p90: number, teamCount: number, plotW: number = PLOT_W): RankMarkExtent {
  const clampedLeft = Math.min(Math.max(x(p10, teamCount, plotW), 0), plotW);
  const clampedRight = Math.min(Math.max(x(p90, teamCount, plotW), 0), plotW);
  const span = clampedRight - clampedLeft;
  const width = Math.min(Math.max(span, SIM_GEOMETRY.BAND_MIN_W), plotW);
  const left = Math.min(clampedLeft, plotW - width);
  return { left, width };
}

/** Left edge of the median tick, centred on `x(median)` and kept in the plot. */
export function medianTickLeft(median: number, teamCount: number, plotW: number = PLOT_W): number {
  const half = SIM_GEOMETRY.MEDIAN_TICK_W / 2;
  const raw = x(median, teamCount, plotW) - half;
  return Math.min(Math.max(raw, 0), plotW - SIM_GEOMETRY.MEDIAN_TICK_W);
}

/** A histogram bar, at least 1px wide with a gap between bars. Height is set elsewhere. */
export function histBarExtent(rank: number, teamCount: number, plotW: number = PLOT_W): RankMarkExtent {
  const width = Math.max(1, rankSlotWidth(teamCount, plotW) - SIM_GEOMETRY.BAR_GAP);
  const raw = x(rank, teamCount, plotW) - width / 2;
  const left = Math.min(Math.max(raw, 0), plotW - width);
  return { left, width };
}

/** Room for a three digit label plus a gap. */
export const RANK_TICK_MIN_GAP_PX = 28;

const RANK_TICK_STEP_LADDER = [1, 2, 5, 10, 20, 25, 50] as const;

/**
 * Picks the smallest step that keeps labels `RANK_TICK_MIN_GAP_PX` apart. Rank
 * 1 and `teamCount` are always kept; interior ticks too close to either drop.
 */
export function rankAxisTicks(teamCount: number, plotW: number = PLOT_W): number[] {
  if (!(teamCount > 1)) return [1];

  let step: number = RANK_TICK_STEP_LADDER[RANK_TICK_STEP_LADDER.length - 1]!;
  for (const candidate of RANK_TICK_STEP_LADDER) {
    if (x(1 + candidate, teamCount, plotW) - x(1, teamCount, plotW) >= RANK_TICK_MIN_GAP_PX) {
      step = candidate;
      break;
    }
  }

  const candidates: number[] = [1];
  for (let rank = 1 + step; rank < teamCount; rank += step) candidates.push(rank);
  candidates.push(teamCount);

  const kept: number[] = [];
  for (const candidate of candidates) {
    if (candidate === 1 || candidate === teamCount) {
      kept.push(candidate);
      continue;
    }
    const last = kept[kept.length - 1]!;
    if (x(candidate, teamCount, plotW) - x(last, teamCount, plotW) >= RANK_TICK_MIN_GAP_PX) kept.push(candidate);
  }

  if (kept.length >= 2) {
    const lastInteriorIdx = kept.length - 2;
    const lastInterior = kept[lastInteriorIdx]!;
    const anchor = kept[kept.length - 1]!;
    if (lastInterior !== 1 && x(anchor, teamCount, plotW) - x(lastInterior, teamCount, plotW) < RANK_TICK_MIN_GAP_PX) {
      kept.splice(lastInteriorIdx, 1);
    }
  }

  return kept;
}
