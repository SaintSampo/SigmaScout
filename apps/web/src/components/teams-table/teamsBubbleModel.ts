/**
 * Data, axes and hit testing for the Teams bubble chart. No React or DOM, since
 * jsdom does no layout and this way hit testing is testable. Rows arrive
 * already filtered. A row with no tier for the chosen axis is `"neutral"`.
 */
import type { TeamRow } from "./rowModel.js";
import { TOTAL_KEY } from "../../lib/metricKeys.js";

export type BubbleTone = "neutral" | "rare" | "epic" | "legendary";

export type BubbleColorBy = "total" | "sigma";

/** Neutral first and legendary last, so the few rare dots stay on top. Also the key order. */
export const BUBBLE_TONE_DRAW_ORDER: readonly BubbleTone[] = ["neutral", "rare", "epic", "legendary"];

/** One plotted team. The algorithm's `spread` is left off on purpose so it cannot be shown. */
export interface BubblePoint {
  teamKey: string;
  teamNumber: number;
  nickname: string;
  x: number;
  y: number;
  tone: BubbleTone;
}

export interface BubbleAxis {
  domain: readonly [number, number];
  ticks: readonly number[];
    /** Used by every tick label on the axis. */
  decimals: number;
}

export interface BubbleModel {
  points: readonly BubblePoint[];
    /** Rows with a Total but no Sigma Score. */
  omittedNoSigma: number;
    /** True if any row has a Sigma Score (SPR only). Drives the no Sigma state. */
  hasAnySigma: boolean;
  omittedNoTotal: number;
  x: BubbleAxis;
  y: BubbleAxis;
}

export interface PlotRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** All chart geometry comes from here. */
export const BUBBLE_CHART = Object.freeze({
  height: 420,
  fallbackWidth: 880,
  marginTop: 12,
  marginRight: 16,
  marginBottom: 48,
  marginLeft: 64,
  dotRadius: 2.5,
  targetTickCount: 6,
    /** Also the hit grid's cell size. The 3x3 scan in `hitTestNearest` needs cell size >= hit radius. */
  hitRadius: 12,
  highlightRadius: 6,
    /** Declared, not measured; the card and `tooltipAnchorFor` must agree. */
  tooltipWidth: 220,
  tooltipHeight: 96,
  tooltipOffset: 12,
});

/** Sigma Score: one standard deviation of a robot's share of the alliance's miss. Not the Match Band. */
export const SIGMA_AXIS_LABEL = "Sigma Score";

/** Never gives negative sizes. */
export function plotRectFor(width: number): PlotRect {
  const safeWidth = Math.max(0, width);
  return {
    left: BUBBLE_CHART.marginLeft,
    top: BUBBLE_CHART.marginTop,
    width: Math.max(0, safeWidth - BUBBLE_CHART.marginLeft - BUBBLE_CHART.marginRight),
    height: Math.max(0, BUBBLE_CHART.height - BUBBLE_CHART.marginTop - BUBBLE_CHART.marginBottom),
  };
}

const STEP_FRACTIONS = [1, 2, 5] as const;

function niceStep(rawStep: number): number {
  if (rawStep <= 0) return 1;
  const exponent = Math.floor(Math.log10(rawStep));
  const base = 10 ** exponent;
  for (const fraction of STEP_FRACTIONS) {
    const candidate = fraction * base;
    if (candidate >= rawStep) return candidate;
  }
  return 10 * base;
}

/** 1, 2, 5 ticks. `min === max` is widened first so the domain is never empty. */
export function niceAxis(min: number, max: number, targetTickCount: number): BubbleAxis {
  const widenedMin = min === max ? min - 0.5 : min;
  const widenedMax = min === max ? max + 0.5 : max;
  const rawStep = (widenedMax - widenedMin) / targetTickCount;
  const step = niceStep(rawStep);
  const decimals = Math.min(2, Math.max(0, -Math.floor(Math.log10(step))));
  const roundTo = (value: number): number => Number(value.toFixed(decimals));

  const rawLo = Math.floor(widenedMin / step) * step;
  const rawHi = Math.ceil(widenedMax / step) * step;
  const tickCount = Math.round((rawHi - rawLo) / step) + 1;
  const ticks = Array.from({ length: tickCount }, (_, index) => roundTo(rawLo + index * step));

  return {
    domain: [ticks[0]!, ticks[ticks.length - 1]!],
    ticks,
    decimals,
  };
}

export function projectX(value: number, axis: BubbleAxis, plot: PlotRect): number {
  const [lo, hi] = axis.domain;
  const span = hi - lo;
  const fraction = span === 0 ? 0 : (value - lo) / span;
  return plot.left + fraction * plot.width;
}

/** SVG y grows downward, so it is inverted. */
export function projectY(value: number, axis: BubbleAxis, plot: PlotRect): number {
  const [lo, hi] = axis.domain;
  const span = hi - lo;
  const fraction = span === 0 ? 0 : (value - lo) / span;
  return plot.top + plot.height - fraction * plot.height;
}

/** Common and unranked both map to `"neutral"`. */
function toneForSigmaTier(sigmaTier: TeamRow["sigmaTier"]): BubbleTone {
  return sigmaTier === "rare" || sigmaTier === "epic" || sigmaTier === "legendary" ? sigmaTier : "neutral";
}

/** `colorBy` only changes `tone`. With no points both axes are 0 to 1. */
export function buildBubbleModel(rows: readonly TeamRow[], colorBy: BubbleColorBy = "total"): BubbleModel {
  const points: BubblePoint[] = [];
  let omittedNoSigma = 0;
  let hasAnySigma = false;
  let omittedNoTotal = 0;

  for (const row of rows) {
    if (row.sigmaScore !== undefined) hasAnySigma = true;
    const total = row.metrics[TOTAL_KEY];
    if (total === undefined) {
      omittedNoTotal += 1;
      continue;
    }
    if (row.sigmaScore === undefined) {
      omittedNoSigma += 1;
      continue;
    }
    points.push({
      teamKey: row.teamKey,
      teamNumber: row.teamNumber,
      nickname: row.nickname,
      x: total.value,
      y: row.sigmaScore,
      tone: colorBy === "sigma" ? toneForSigmaTier(row.sigmaTier) : total.tier ?? "neutral",
    });
  }

  const xValues = points.map((point) => point.x);
  const yValues = points.map((point) => point.y);
  const x =
    points.length === 0
      ? niceAxis(0, 1, BUBBLE_CHART.targetTickCount)
      : niceAxis(Math.min(...xValues), Math.max(...xValues), BUBBLE_CHART.targetTickCount);
  const y =
    points.length === 0
      ? niceAxis(0, 1, BUBBLE_CHART.targetTickCount)
      : niceAxis(Math.min(...yValues), Math.max(...yValues), BUBBLE_CHART.targetTickCount);

  return { points, omittedNoSigma, omittedNoTotal, hasAnySigma, x, y };
}

/** Shared so the highlight ring lands exactly on its dot. */
function roundCoord(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * One `d` string of circles per tone. Keep the nonzero fill rule: under
 * `evenodd` overlapping dots would punch holes.
 */
export function tonePathData(points: readonly BubblePoint[], x: BubbleAxis, y: BubbleAxis, plot: PlotRect): string {
  const r = BUBBLE_CHART.dotRadius;
  const subpaths: string[] = [];
  for (const point of points) {
    const cx = roundCoord(projectX(point.x, x, plot));
    const cy = roundCoord(projectY(point.y, y, plot));
    subpaths.push(`M${cx},${cy}m-${r},0a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 -${2 * r},0`);
  }
  return subpaths.join("");
}

/** Grid index over the points. `buckets` is a flat array, not a string keyed `Map`, to avoid allocating on each pointer move. */
export interface BubbleHitIndex {
  cx: Float64Array;
  cy: Float64Array;
  teamNumbers: Int32Array;
  originX: number;
  originY: number;
  cellSize: number;
  cols: number;
  rows: number;
  buckets: readonly (readonly number[])[];
}

/** A zero sized plot still yields a 1x1 grid. */
export function buildHitIndex(points: readonly BubblePoint[], x: BubbleAxis, y: BubbleAxis, plot: PlotRect): BubbleHitIndex {
  const cellSize = BUBBLE_CHART.hitRadius;
  const originX = plot.left;
  const originY = plot.top;
  const cols = Math.max(1, Math.ceil(plot.width / cellSize) + 1);
  const rows = Math.max(1, Math.ceil(plot.height / cellSize) + 1);

  const cx = new Float64Array(points.length);
  const cy = new Float64Array(points.length);
  const teamNumbers = new Int32Array(points.length);
  const buckets: number[][] = Array.from({ length: cols * rows }, () => []);

  for (let i = 0; i < points.length; i++) {
    const point = points[i]!;
    const px = roundCoord(projectX(point.x, x, plot));
    const py = roundCoord(projectY(point.y, y, plot));
    cx[i] = px;
    cy[i] = py;
    teamNumbers[i] = point.teamNumber;

    let col = Math.floor((px - originX) / cellSize);
    let row = Math.floor((py - originY) / cellSize);
    if (col < 0) col = 0;
    else if (col >= cols) col = cols - 1;
    if (row < 0) row = 0;
    else if (row >= rows) row = rows - 1;
    buckets[row * cols + col]!.push(i);
  }

  return { cx, cy, teamNumbers, originX, originY, cellSize, cols, rows, buckets };
}

/**
 * Index of the nearest point within `hitRadius`, or `null`. The clamped 3x3
 * scan finds every such point because cell size equals the radius. Ties go to
 * the lower team number. Allocates nothing.
 */
export function hitTestNearest(index: BubbleHitIndex, px: number, py: number): number | null {
  const { cx, cy, teamNumbers, originX, originY, cellSize, cols, rows, buckets } = index;
  const radius = BUBBLE_CHART.hitRadius;
  const radiusSq = radius * radius;

  let pointerCol = Math.floor((px - originX) / cellSize);
  let pointerRow = Math.floor((py - originY) / cellSize);
  if (pointerCol < 0) pointerCol = 0;
  else if (pointerCol >= cols) pointerCol = cols - 1;
  if (pointerRow < 0) pointerRow = 0;
  else if (pointerRow >= rows) pointerRow = rows - 1;

  let best: number | null = null;
  let bestDistSq = Infinity;

  for (let row = Math.max(0, pointerRow - 1); row <= Math.min(rows - 1, pointerRow + 1); row++) {
    for (let col = Math.max(0, pointerCol - 1); col <= Math.min(cols - 1, pointerCol + 1); col++) {
      const bucket = buckets[row * cols + col]!;
      for (let k = 0; k < bucket.length; k++) {
        const i = bucket[k]!;
        const dx = cx[i]! - px;
        const dy = cy[i]! - py;
        const distSq = dx * dx + dy * dy;
        if (distSq > radiusSq) continue;
        if (
          distSq < bestDistSq ||
          (distSq === bestDistSq && best !== null && teamNumbers[i]! < teamNumbers[best]!)
        ) {
          best = i;
          bestDistSq = distSq;
        }
      }
    }
  }

  return best;
}

/** Down and right of the point, flipping left or up to stay in the plot. */
export function tooltipAnchorFor(cx: number, cy: number, plot: PlotRect): { left: number; top: number } {
  const { tooltipWidth, tooltipHeight, tooltipOffset } = BUBBLE_CHART;

  let left = cx + tooltipOffset;
  if (left + tooltipWidth > plot.left + plot.width) {
    left = cx - tooltipOffset - tooltipWidth;
  }

  let top = cy + tooltipOffset;
  if (top + tooltipHeight > plot.top + plot.height) {
    top = cy - tooltipOffset - tooltipHeight;
  }

  return { left: Math.max(0, left), top: Math.max(0, top) };
}
