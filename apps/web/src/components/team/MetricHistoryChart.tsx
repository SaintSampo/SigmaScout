/**
 * The Metric History chart: Total by match, with a ± Sigma band for SPR.
 * Default export so Recharts is imported lazily.
 *
 * No `ResponsiveContainer`: its `ResizeObserver` never fires under jsdom, so the
 * width is measured by hand with a fallback.
 */
import { useLayoutEffect, useRef, useState } from "react";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceArea, XAxis, YAxis } from "recharts";
import { TOTAL_KEY } from "@/lib/metricKeys";
import type { MetricHistoryRow } from "../../../../../packages/harness/metricHistorySchema.js";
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

/** A custom label so the truncated name can carry a `<title>` with the full one. */
function eventBandLabel(fullName: string) {
  return function EventBandLabel(props: { viewBox?: { x: number; y: number; width: number; height: number } }) {
    const { viewBox } = props;
    if (viewBox === undefined) return null;
    const { x, y, width } = viewBox;
    return (
      <g>
        <title>{fullName}</title>
        <text x={x + width / 2} y={y + 14} textAnchor="middle" fontSize={12} fill="var(--color-text-muted)">
          {truncateEventLabel(fullName, width)}
        </text>
      </g>
    );
  };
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

  const xDomain: [number, number] | [string, string] = points.length === 0 ? [0, 1] : ["dataMin", "dataMax"];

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

  return (
    <>
      <div ref={containerRef} className="h-[280px] w-full" data-testid="metric-history-chart">
        <ComposedChart width={width} height={CHART_HEIGHT} data={data} margin={{ top: 24, right: 16, bottom: 24, left: 8 }}>
          <CartesianGrid stroke="var(--color-border)" strokeOpacity={0.4} />
          {points.length > 0 &&
            bands.map((band, index) => (
              <ReferenceArea
                key={`${band.eventKey}-${band.index}`}
                x1={band.startX - 0.5}
                x2={band.endX + 0.5}
                ifOverflow="visible"
                fill={index % 2 === 1 ? "var(--color-bg-surface)" : "transparent"}
                fillOpacity={0.7}
                stroke="none"
                label={eventBandLabel(eventNameByKey[band.eventKey] ?? band.eventKey)}
              />
            ))}
          <XAxis
            dataKey="x"
            type="number"
            domain={xDomain}
            allowDecimals={false}
            tick={{ fill: "var(--color-text-muted)", fontSize: 12 }}
            label={{ value: "Match sequence", position: "insideBottom", offset: -8, fill: "var(--color-text-muted)", fontSize: 12 }}
          />
          <YAxis
            domain={yDomain}
            ticks={yTicks}
            width={yAxisWidth}
            tickFormatter={formatYAxisTick}
            tick={{ fill: "var(--color-text-muted)", fontSize: 12 }}
            label={{ value: "Total", angle: -90, position: "insideLeft", fill: "var(--color-text-muted)", fontSize: 12 }}
          />
                    {/* The band may dip below zero for a low Total with a wide Sigma. That is the honest ±1 SD; do not clamp it. */}
          {drawBand && <Area dataKey="band" stroke="none" fill={BAND_FILL} fillOpacity={BAND_FILL_OPACITY} connectNulls={false} isAnimationActive={false} />}
          {points.length > 0 && <Line dataKey="value" stroke={LINE_STROKE} strokeWidth={LINE_WIDTH_PX} connectNulls={false} isAnimationActive={false} />}
        </ComposedChart>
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
