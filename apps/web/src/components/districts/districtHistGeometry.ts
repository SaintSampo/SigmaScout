/**
 * The one adapter between a points axis and `lib/simAxis.ts`, which draws the
 * rank plot. A histogram over `0..m` has `m + 1` bins and point value `v` is
 * slot `v + 1`. Keep that `+ 1` here: a caller must not pass raw points to
 * `simAxis`.
 */
import { PLOT_W, SIM_GEOMETRY, medianTickLeft, rankBandExtent, rankSlotWidth, x, type RankMarkExtent } from "../../lib/simAxis.js";

// `SIM_GEOMETRY.BAND_OPACITY` is already the percentage inside
// `--sim-band-overlay` in `theme.css`. Applying it again as CSS opacity makes
// the band invisible.
export { PLOT_W, SIM_GEOMETRY };
export type { RankMarkExtent };

/** A points histogram over `0..maxPoints` occupies this many slots. */
export function pointSlots(maxPoints: number): number {
  return Math.max(1, Math.round(maxPoints) + 1);
}

/** Point value `v`'s visual centre. */
export function pointX(value: number, maxPoints: number, plotW: number = PLOT_W): number {
  return x(value + 1, pointSlots(maxPoints), plotW);
}

/**
 * The 10th to 90th band on a points axis. A single point distribution still
 * gets `SIM_GEOMETRY.BAND_MIN_W`: an invisible band would read as certainty.
 */
export function pointBandExtent(p10: number, p90: number, maxPoints: number, plotW: number = PLOT_W): RankMarkExtent {
  return rankBandExtent(p10 + 1, p90 + 1, pointSlots(maxPoints), plotW);
}

/** The median tick's left offset on a points axis. */
export function pointMedianTickLeft(median: number, maxPoints: number, plotW: number = PLOT_W): number {
  return medianTickLeft(median + 1, pointSlots(maxPoints), plotW);
}

// The verdict drawer's chart: one responsive SVG with binned bars that touch.
/** The verdict chart's width in SVG units. */
export const VERDICT_PLOT_W = 560;

/** The verdict chart's sizes, in SVG units. */
export const VERDICT_GEOMETRY = {
  PLOT_H: 84,
  AXIS_H: 16,
  BOTTOM_PAD: 4,
  TOP_MARKED: 20,
  TOP_PLAIN: 6,
  BAR_MAX_H: 82,
  BAND_MIN_W: 3,
  BIN_TARGET: 95,
  LABEL_GAP: 5,
  LABEL_EDGE: 80,
  LABEL_RISE: 7,
  LINE_RISE: 2,
  TICK_LABEL_DROP: 13,
} as const;

/** Point values per bar. One bar per point is too thin to see on a long axis. */
export function pointBinSize(maxPoints: number): number {
  return Math.max(1, Math.ceil(pointSlots(maxPoints) / VERDICT_GEOMETRY.BIN_TARGET));
}

/** One bar over point values `from` to `to`, edge to edge with no gap, so bins tile the axis. */
export function pointBinExtent(from: number, to: number, maxPoints: number, plotW: number = PLOT_W): RankMarkExtent {
  const slots = pointSlots(maxPoints);
  const half = rankSlotWidth(slots, plotW) / 2;
  const left = x(from + 1, slots, plotW) - half;
  const right = x(to + 1, slots, plotW) + half;
  return { left, width: right - left };
}

/**
 * `pointBandExtent` widened about its centre to `VERDICT_GEOMETRY.BAND_MIN_W`
 * and clamped into `[0, plotW]`. Also draws the hatched cutoff zone.
 */
export function pointVerdictBandExtent(p10: number, p90: number, maxPoints: number, plotW: number = PLOT_W): RankMarkExtent {
  const base = pointBandExtent(p10, p90, maxPoints, plotW);
  if (base.width >= VERDICT_GEOMETRY.BAND_MIN_W) return base;
  const width = Math.min(VERDICT_GEOMETRY.BAND_MIN_W, plotW);
  const centre = base.left + base.width / 2;
  const left = Math.min(Math.max(centre - width / 2, 0), plotW - width);
  return { left, width };
}

/** The verdict chart's axis ticks, from 0 up to the ceiling. */
export function pointVerdictAxisTicks(maxPoints: number): number[] {
  const step = maxPoints > 300 ? 100 : maxPoints > 100 ? 50 : maxPoints > 40 ? 20 : 10;
  const ticks: number[] = [];
  for (let value = 0; value <= maxPoints; value += step) ticks.push(value);
  return ticks;
}
