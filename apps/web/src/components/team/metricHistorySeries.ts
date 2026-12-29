// Series maths for the metric history chart. No React or Recharts, so the eager tab can import it.
import type { MetricHistoryRow } from "../../../../../packages/harness/metricHistorySchema.js";
import { SIGMA_METRIC_KEY, usesSigmaScore } from "../../../../../packages/harness/sigmaScore.js";
import { TOTAL_METRIC_KEY } from "../../../../../packages/core/algorithms/types.js";

/** Shared by the chart legend and the skeleton spacer to avoid layout shift. */
export const METRIC_HISTORY_LEGEND_HEIGHT_PX = 24;

export interface MetricSeriesPoint {
    /** 1 based position in the team's own history. */
  x: number;
  value: number | undefined;
    /** Sigma Score after this match. Not the metric's `spread`, which must never be shown. */
  sigma: number | undefined;
  matchKey: string;
  eventKey: string;
}

export interface EventBand {
  eventKey: string;
  startX: number;
  endX: number;
  index: number;
}

/**
 * `x` is the array position, not `row.matchIndex`, which counts the whole
 * season's matches and would leave gaps. Rows are already in order. A missing
 * value stays undefined so it draws as a gap, not zero.
 */
export function buildMetricSeries(rows: readonly MetricHistoryRow[], metricKey: string): MetricSeriesPoint[] {
  return rows.map((row, index) => {
    const metric = row.metrics[metricKey];
    return {
      x: index + 1,
      value: metric?.value,
      sigma: row.metrics[SIGMA_METRIC_KEY]?.value,
      matchKey: row.matchKey,
      eventKey: row.eventKey,
    };
  });
}

/** A new band wherever `eventKey` changes. */
export function detectEventBands(points: readonly MetricSeriesPoint[]): EventBand[] {
  const bands: EventBand[] = [];
  for (const point of points) {
    const last = bands[bands.length - 1];
    if (last !== undefined && last.eventKey === point.eventKey) {
      last.endX = point.x;
      continue;
    }
    bands.push({ eventKey: point.eventKey, startX: point.x, endX: point.x, index: bands.length });
  }
  return bands;
}

/** Total ± one Sigma. `null` draws a gap, never a zero width band. */
export function sigmaBandFor(point: Pick<MetricSeriesPoint, "value" | "sigma">): [number, number] | null {
  if (point.value === undefined || point.sigma === undefined) return null;
  return [point.value - point.sigma, point.value + point.sigma];
}

/** True only for a Sigma algorithm with at least one published per match sigma. */
export function drawsSigmaBand(rows: readonly MetricHistoryRow[], algorithmId: string): boolean {
  if (!usesSigmaScore(algorithmId)) return false;
  return buildMetricSeries(rows, TOTAL_METRIC_KEY).some((point) => sigmaBandFor(point) !== null);
}

const Y_AXIS_TARGET_INTERVALS = 4;

/**
 * Rounds both bounds out to a nice step and returns the ticks. Recharts starts
 * ticks at the domain minimum, so an arbitrary band edge would make every label
 * arbitrary. `toPrecision` and `+ 0` remove float noise and `-0`.
 */
export function niceYAxis(min: number, max: number): { domain: [number, number]; ticks: number[] } {
  const raw = (max - min) / Y_AXIS_TARGET_INTERVALS;
  let step = 1;
  if (raw > 0) {
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    const fraction = raw / magnitude;
    step = (fraction < 1.5 ? 1 : fraction < 3 ? 2 : fraction < 7 ? 5 : 10) * magnitude;
  }
  const clean = (value: number): number => Number(value.toPrecision(12)) + 0;
  const lo = clean(Math.floor(min / step) * step);
  const hi = clean(Math.ceil(max / step) * step);
  const count = Math.round((hi - lo) / step);
  const ticks: number[] = [];
  for (let k = 0; k <= count; k++) ticks.push(clean(lo + k * step));
  return { domain: [lo, hi], ticks };
}
