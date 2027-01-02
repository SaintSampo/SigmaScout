/**
 * The Metric History chart: Total by match, with a ± Sigma band for SPR. Plain SVG, drawn by
 * hand: it is the site's one line chart, and a chart library cost more to load than the rest
 * of the team page.
 *
 * Every mark is placed by the two scales below, so nothing can drift out of line with an axis.
 * The width is measured by hand with a fallback, because jsdom reports none.
 */
import { useLayoutEffect, useRef, useState } from "react";
import { TOTAL_KEY } from "@/lib/metricKeys";
import type { MetricHistoryRow } from "../../../../../packages/wire/metricHistorySchema.js";
import { buildMetricSeries, detectEventBands, drawsSigmaBand, METRIC_HISTORY_LEGEND_HEIGHT_PX, niceYAxis, sigmaBandFor } from "./metricHistorySeries.js";

/** Exported so the legend swatches and tests use the same tokens. The band is passive, so it is not the accent colour. */
export const BAND_FILL = "var(--color-text-muted)";
export const BAND_FILL_OPACITY = 0.18;
export const LINE_STROKE = "var(--color-text-primary)";
export const LINE_WIDTH_PX = 2;

export interface MetricHistoryChartProps {
  rows: readonly MetricHistoryRow[];
  algorithmId: string;
  season: number;
    /** Event names by key; `metricHistory` rows carry only the key. */
  eventNameByKey: Readonly<Record<string, string>>;
}

interface ChartDatum {
  x: number;
  value: number | null;
  band: [number, number] | null;
  matchKey: string;
  eventKey: string;
}

const DEFAULT_CHART_WIDTH = 640;
const CHART_HEIGHT = 280;
/** Pixels per character at 12px, on the safe side. */
const EVENT_LABEL_CHAR_WIDTH_PX = 6.4;
const EVENT_LABEL_PADDING_PX = 8;

const Y_AXIS_TICK_DECIMALS = 2;
const Y_AXIS_CHAR_WIDTH_PX = 9;
const Y_AXIS_WIDTH_PADDING_PX = 24;
const MIN_Y_AXIS_WIDTH_PX = 48;

/** Two decimals with trailing zeros stripped. */
function formatYAxisTick(value: number): string {
  return Number(value.toFixed(Y_AXIS_TICK_DECIMALS)).toString();
}

/** Sized from every value on the axis, band edges included, not just the line. */
function computeYAxisWidth(domainValues: readonly number[]): number {
  if (domainValues.length === 0) return MIN_Y_AXIS_WIDTH_PX;
  const longestLabelLength = domainValues.reduce((max, value) => Math.max(max, formatYAxisTick(value).length), 0);
  return Math.max(MIN_Y_AXIS_WIDTH_PX, longestLabelLength * Y_AXIS_CHAR_WIDTH_PX + Y_AXIS_WIDTH_PADDING_PX);
}

/** Fits the label to its band's width. The full name stays in the SVG `<title>`. */
function truncateEventLabel(name: string, bandWidthPx: number): string {
  const maxChars = Math.max(4, Math.floor((bandWidthPx - EVENT_LABEL_PADDING_PX) / EVENT_LABEL_CHAR_WIDTH_PX));
  return name.length > maxChars ? `${name.slice(0, maxChars - 1)}…` : name;
}

const MARGIN = { top: 24, right: 16, bottom: 24, left: 8 } as const;
const X_AXIS_HEIGHT_PX = 30;
const TICK_LENGTH_PX = 6;
const DOT_RADIUS_PX = 2.5;
/** Below this spacing the dots run together and only thicken the line, so they are left out. */
const MIN_DOT_SPACING_PX = 6;
/** A band narrower than this has no room for even a cut down name. Its full name stays in the `<title>`. */
const MIN_LABELLED_BAND_PX = 34;
/** About one X tick per this many pixels. */
const X_TICK_SPACING_PX = 56;

/** Whole number ticks at a 1, 2 or 5 step, never more than fit. */
function xAxisTicks(min: number, max: number, plotWidth: number): number[] {
  const wanted = Math.max(2, Math.floor(plotWidth / X_TICK_SPACING_PX));
  const rough = Math.max(1, (max - min) / wanted);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * magnitude).find((candidate) => candidate >= rough) ?? 10 * magnitude);
  const ticks: number[] = [];
  for (let tick = Math.ceil(min / step) * step; tick <= max; tick += step) ticks.push(tick);
  return ticks;
}

/** Splits a series at its gaps, so a missing value breaks the line and the band. */
function runsOf<T>(items: readonly T[], present: (item: T) => boolean): T[][] {
  const runs: T[][] = [];
  let current: T[] = [];
  for (const item of items) {
    if (present(item)) current.push(item);
    else if (current.length > 0) {
      runs.push(current);
      current = [];
    }
  }
  if (current.length > 0) runs.push(current);
  return runs;
}

/** Event background bands, then the Sigma band, then the line, so later marks paint on top. */
export default function MetricHistoryChart({ rows, algorithmId, eventNameByKey }: MetricHistoryChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number>(DEFAULT_CHART_WIDTH);

  useLayoutEffect(() => {
    const measure = (): void => {
      const el = containerRef.current;
      if (!el) return;
      const measured = el.getBoundingClientRect().width;
      setWidth(measured > 0 ? measured : DEFAULT_CHART_WIDTH);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const points = buildMetricSeries(rows, TOTAL_KEY);
    // One flag for the Area, the Y domain and the legend, so they cannot disagree.
  const drawBand = drawsSigmaBand(rows, algorithmId);
  const bands = detectEventBands(points);

  const data: ChartDatum[] = points.map((point) => ({
    x: point.x,
    value: point.value ?? null,
    band: drawBand ? sigmaBandFor(point) : null,
    matchKey: point.matchKey,
    eventKey: point.eventKey,
  }));

    // All values on the Y axis: the line and both band edges.
  const yAxisDomainValues: number[] = [];
  for (const datum of data) {
    if (datum.value !== null) yAxisDomainValues.push(datum.value);
    if (datum.band !== null) yAxisDomainValues.push(datum.band[0], datum.band[1]);
  }
  let yAxisWidth = computeYAxisWidth(yAxisDomainValues);

    // Headroom keeps the data clear of the event labels at the top of the plot.
    // Flat data pads by 1 so the domain never collapses.
  let yDomain: [number, number] | undefined;
  let yTicks: number[] | undefined;
  if (yAxisDomainValues.length > 0) {
    const dataMin = Math.min(...yAxisDomainValues);
    const dataMax = Math.max(...yAxisDomainValues);
    const headroom = dataMax > dataMin ? (dataMax - dataMin) * 0.12 : 1;
        // The axis always includes zero, since a cut off axis exaggerates change.
        // Totals can be negative, hence both clamps. Headroom uses the data range,
        // not the range stretched to zero.
    const yMaxExtended = Math.max(0, dataMax + headroom);
    const yMinExtended = Math.min(0, dataMin);
        // Nice steps through zero (see `niceYAxis`).
    const axis = niceYAxis(yMinExtended, yMaxExtended);
    yDomain = axis.domain;
    yTicks = axis.ticks;
        // Widen again: the headroom may have added a digit.
    yAxisWidth = computeYAxisWidth([...yAxisDomainValues, yMaxExtended, yMinExtended, ...axis.ticks]);
  }

  // Geometry. Half a match of room on each side, so the first and last event bands are whole.
  const plotLeft = MARGIN.left + yAxisWidth;
  const plotRight = Math.max(plotLeft + 1, width - MARGIN.right);
  const plotTop = MARGIN.top;
  const plotBottom = CHART_HEIGHT - MARGIN.bottom - X_AXIS_HEIGHT_PX;
  const xMin = points.length === 0 ? 0 : points[0]!.x - 0.5;
  const xMax = points.length === 0 ? 1 : points[points.length - 1]!.x + 0.5;
  const [yMin, yMax] = yDomain ?? [0, 1];
  const xScale = (x: number): number => plotLeft + ((x - xMin) / (xMax - xMin)) * (plotRight - plotLeft);
  const yScale = (y: number): number => plotBottom - ((y - yMin) / (yMax - yMin)) * (plotBottom - plotTop);
  const xTicks = points.length === 0 ? [] : xAxisTicks(Math.ceil(xMin), Math.floor(xMax), plotRight - plotLeft);

  const lineRuns = runsOf(data, (datum) => datum.value !== null);
  const dotsFit = (plotRight - plotLeft) / Math.max(1, data.length) >= MIN_DOT_SPACING_PX;
  // A run of one match has no segment, so its dot is the whole mark and always shows.
  const dotted = lineRuns.filter((run) => dotsFit || run.length === 1).flat();
  const bandRuns = runsOf(data, (datum) => datum.band !== null);
  const path = (coordinates: readonly (readonly [number, number])[]): string => coordinates.map(([x, y], index) => `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`).join("");

  return (
    <>
      <div ref={containerRef} className="h-[280px] w-full" data-testid="metric-history-chart">
        <svg width={width} height={CHART_HEIGHT} role="img" aria-label="Total by match">
          <g data-part="grid" stroke="var(--color-border)" strokeOpacity={0.4}>
            {(yTicks ?? []).map((tick) => (
              <line key={`h${tick}`} x1={plotLeft} x2={plotRight} y1={yScale(tick)} y2={yScale(tick)} />
            ))}
            {xTicks.map((tick) => (
              <line key={`v${tick}`} x1={xScale(tick)} x2={xScale(tick)} y1={plotTop} y2={plotBottom} />
            ))}
          </g>

          {bands.map((band, index) => {
            const left = xScale(band.startX - 0.5);
            const bandWidth = xScale(band.endX + 0.5) - left;
            const fullName = eventNameByKey[band.eventKey] ?? band.eventKey;
            return (
              <g key={`${band.eventKey}-${band.index}`} data-part="event-band">
                <title>{fullName}</title>
                <rect x={left} y={plotTop} width={bandWidth} height={plotBottom - plotTop} fill={index % 2 === 1 ? "var(--color-bg-surface)" : "transparent"} fillOpacity={0.7} />
                {bandWidth >= MIN_LABELLED_BAND_PX && (
                  <text x={left + bandWidth / 2} y={plotTop + 14} textAnchor="middle" fontSize={12} fill="var(--color-text-muted)">
                    {truncateEventLabel(fullName, bandWidth)}
                  </text>
                )}
              </g>
            );
          })}

          <g data-part="axis" data-axis="x" fill="var(--color-text-muted)" fontSize={12}>
            <line x1={plotLeft} x2={plotRight} y1={plotBottom} y2={plotBottom} stroke="var(--color-text-muted)" />
            {xTicks.map((tick) => (
              <g key={tick}>
                <line x1={xScale(tick)} x2={xScale(tick)} y1={plotBottom} y2={plotBottom + TICK_LENGTH_PX} stroke="var(--color-text-muted)" />
                <text x={xScale(tick)} y={plotBottom + TICK_LENGTH_PX + 12} textAnchor="middle">
                  {tick}
                </text>
              </g>
            ))}
            <text x={(plotLeft + plotRight) / 2} y={CHART_HEIGHT - MARGIN.bottom + 12} textAnchor="middle">
              Match sequence
            </text>
          </g>

          <g data-part="axis" data-axis="y" data-width={yAxisWidth} fill="var(--color-text-muted)" fontSize={12}>
            <line x1={plotLeft} x2={plotLeft} y1={plotTop} y2={plotBottom} stroke="var(--color-text-muted)" />
            {(yTicks ?? []).map((tick) => (
              <g key={tick}>
                <line x1={plotLeft - TICK_LENGTH_PX} x2={plotLeft} y1={yScale(tick)} y2={yScale(tick)} stroke="var(--color-text-muted)" />
                <text data-part="y-tick" x={plotLeft - TICK_LENGTH_PX - 2} y={yScale(tick)} dy="0.355em" textAnchor="end">
                  {formatYAxisTick(tick)}
                </text>
              </g>
            ))}
            <text transform={`translate(${MARGIN.left + 12},${(plotTop + plotBottom) / 2}) rotate(-90)`} textAnchor="middle">
              Total
            </text>
          </g>

          {/* The band may dip below zero for a low Total with a wide Sigma. That is the honest ±1 SD; do not clamp it. */}
          {drawBand && bandRuns.length > 0 && (
            <g data-part="band" fill={BAND_FILL} fillOpacity={BAND_FILL_OPACITY}>
              {bandRuns.map((run) => (
                <path
                  key={run[0]!.matchKey}
                  d={`${path([...run.map((datum) => [xScale(datum.x), yScale(datum.band![1])] as const), ...[...run].reverse().map((datum) => [xScale(datum.x), yScale(datum.band![0])] as const)])}Z`}
                />
              ))}
            </g>
          )}

          {lineRuns
            .filter((run) => run.length > 1)
            .map((run) => (
              <path key={run[0]!.matchKey} data-part="line" fill="none" stroke={LINE_STROKE} strokeWidth={LINE_WIDTH_PX} strokeLinejoin="round" d={path(run.map((datum) => [xScale(datum.x), yScale(datum.value!)] as const))} />
            ))}
          {dotted.length > 0 && (
            <g data-part="dots" fill={LINE_STROKE}>
              {dotted.map((datum) => (
                <circle key={datum.matchKey} cx={xScale(datum.x)} cy={yScale(datum.value!)} r={DOT_RADIUS_PX} />
              ))}
            </g>
          )}
        </svg>
      </div>
            {/* Only shown with the band it labels. Fixed height, shared with the tab's skeleton, to avoid layout shift. */}
      {drawBand && (
        <div
          data-testid="metric-history-legend"
          className="flex items-center gap-[var(--spacing-sm)] text-role-label text-[var(--color-text-muted)]"
          style={{ height: METRIC_HISTORY_LEGEND_HEIGHT_PX }}
        >
          <span className="flex items-center gap-[var(--spacing-xs)]">
            <span aria-hidden="true" className="inline-block w-4" style={{ background: LINE_STROKE, height: LINE_WIDTH_PX }} />
            Total
          </span>
          <span className="flex items-center gap-[var(--spacing-xs)]">
            <span aria-hidden="true" className="inline-block h-[10px] w-4" style={{ background: BAND_FILL, opacity: BAND_FILL_OPACITY }} />
            ± Sigma
          </span>
        </div>
      )}
    </>
  );
}
